import { describe, expect, it, vi } from "vitest";
import { createZitadel, zitadelFromEnv } from "../server/zitadel.mjs";

const json = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    statusText: "",
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

describe("zitadel passkey links", () => {
  it("finds a user by email and creates a one-time link", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/management/v1/users/_search")) {
        return json({
          result: [
            { id: "u1", userName: "a@example.com", human: { email: { email: "a@example.com" } } },
          ],
        });
      }
      if (url.endsWith("/management/v1/users/u1/passwordless/_link")) {
        return json({ link: "https://id.example/ui/login/login/passwordless/init?code=1", expiration: "3600s" });
      }
      return json({}, 404);
    }) as typeof fetch;

    const client = createZitadel({ baseUrl: "https://id.example/", token: "pat", fetchImpl });
    const result = await client.createPasskeyLink("A@Example.com");
    expect(result).toEqual({
      link: "https://id.example/ui/login/login/passwordless/init?code=1",
      expiresIn: "3600s",
      userId: "u1",
    });
    expect(calls).toContain("POST https://id.example/management/v1/users/_search");
    expect(calls).toContain("POST https://id.example/management/v1/users/u1/passwordless/_link");
  });

  it("refuses an email the provider does not know", async () => {
    const fetchImpl = vi.fn(async () => json({ result: [] })) as typeof fetch;
    const client = createZitadel({ baseUrl: "https://id.example", token: "pat", fetchImpl });
    await expect(client.createPasskeyLink("missing@example.com")).rejects.toMatchObject({ status: 404 });
  });

  it("is disabled when the environment has no URL or token", () => {
    expect(zitadelFromEnv({})).toBeUndefined();
    expect(zitadelFromEnv({ AVIARY_ZITADEL_URL: "https://id.example" })).toBeUndefined();
  });
});
