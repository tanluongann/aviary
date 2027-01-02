import { describe, expect, it } from "vitest";
import {
  createMailer,
  formatExpiry,
  minutesSetting,
  signInCodeEmail,
  signInCodeTtlMinutes,
  signInEmail,
  signInTtlMinutes,
} from "../server/mail.mjs";

describe("sign-in email", () => {
  it("parses the TTL setting with a default and bounds", () => {
    expect(minutesSetting(undefined, 30)).toBe(30);
    expect(minutesSetting("", 30)).toBe(30);
    expect(minutesSetting("nonsense", 30)).toBe(30);
    expect(minutesSetting("45", 30)).toBe(45);
    expect(minutesSetting("1", 30)).toBe(5);
    expect(minutesSetting("99999", 30)).toBe(24 * 60);
    expect(signInTtlMinutes({ AVIARY_SIGNIN_TTL_MINUTES: "20" })).toBe(20);
    expect(signInTtlMinutes({})).toBe(30);
    expect(formatExpiry(30)).toBe("30m");
  });

  it("builds a one-time sign-in email with the link and expiry", () => {
    const mail = signInEmail({ link: "https://aviary.example/auth/verify?token=abc", minutes: 30 });
    expect(mail.subject).toBe("Sign in to Aviary");
    expect(mail.text).toContain("https://aviary.example/auth/verify?token=abc");
    expect(mail.text).toContain("expires in 30 minutes");
    expect(mail.text).toContain("works once");
    expect(mail.text).toContain("Download Aviary for your device:");
    expect(mail.text).toContain("https://aviary.example/downloads.html");
    expect(mail.html).toContain('href="https://aviary.example/auth/verify?token=abc"');
    expect(mail.html).toContain('href="https://aviary.example/downloads.html"');
    expect(mail.html).toContain("Download Aviary for your device");
  });

  it("builds a six-digit sign-in code email with its expiry", () => {
    const mail = signInCodeEmail({ code: "042917", minutes: 10 });
    expect(mail.subject).toBe("Your Aviary sign-in code");
    expect(mail.text).toContain("042917");
    expect(mail.text).toContain("expires in 10 minutes");
    expect(mail.html).toContain("042917");
    expect(mail.html).toContain("10 minutes");
    expect(signInCodeTtlMinutes({})).toBe(10);
    expect(signInCodeTtlMinutes({ AVIARY_SIGNIN_CODE_TTL_MINUTES: "15" })).toBe(15);
    expect(signInCodeTtlMinutes({ AVIARY_SIGNIN_CODE_TTL_MINUTES: "999" })).toBe(60);
  });

  it("stays disabled and says why until a backend and sender are configured", async () => {
    const unset = createMailer({ env: {} });
    expect(unset.enabled).toBe(false);
    expect(unset.reason).toContain("AVIARY_EMAIL_BACKEND");
    await expect(unset.sendSignIn({ to: "luna@example.com", link: "https://x" })).rejects.toThrow(
      /email is not configured/,
    );
    await expect(unset.sendSignInCode({ to: "luna@example.com", code: "123456" })).rejects.toThrow(
      /email is not configured/,
    );

    const noFrom = createMailer({ env: { AVIARY_EMAIL_BACKEND: "ses" } });
    expect(noFrom.enabled).toBe(false);
    expect(noFrom.reason).toContain("AVIARY_EMAIL_FROM");

    const unknown = createMailer({ env: { AVIARY_EMAIL_BACKEND: "smtp", AVIARY_EMAIL_FROM: "x@y.z" } });
    expect(unknown.enabled).toBe(false);
    expect(unknown.reason).toContain("smtp");
  });

  it("sends through SES from the configured identity", async () => {
    const sent: Array<{ input: any }> = [];
    const client = {
      send: async (command: { input: any }) => {
        sent.push(command);
        return { MessageId: "ses-message-1" };
      },
    };
    const mailer = createMailer({
      env: {
        AVIARY_EMAIL_BACKEND: "ses",
        AVIARY_EMAIL_FROM: "Aviary <no-reply@aviary.example.com>",
        AVIARY_EMAIL_REGION: "ap-northeast-1",
      },
      client,
    });
    expect(mailer.enabled).toBe(true);
    expect(mailer.region).toBe("ap-northeast-1");
    const result = await mailer.sendSignIn({
      to: "luna@example.com",
      link: "https://aviary.example/auth/verify?token=abc",
      minutes: 30,
    });
    expect(result).toMatchObject({ messageId: "ses-message-1", to: "luna@example.com", subject: "Sign in to Aviary" });
    expect(sent).toHaveLength(1);
    const input = sent[0].input;
    expect(input.FromEmailAddress).toBe("Aviary <no-reply@aviary.example.com>");
    expect(input.Destination.ToAddresses).toEqual(["luna@example.com"]);
    expect(input.Content.Simple.Subject.Data).toBe("Sign in to Aviary");
    expect(input.Content.Simple.Body.Text.Data).toContain("https://aviary.example/auth/verify?token=abc");
    expect(input.Content.Simple.Body.Text.Data).toContain("30 minutes");
    expect(input.Content.Simple.Body.Html.Data).toContain("Sign in");
  });

  it("sends a six-digit sign-in code through SES", async () => {
    const sent: Array<{ input: any }> = [];
    const client = {
      send: async (command: { input: any }) => {
        sent.push(command);
        return { MessageId: "ses-message-2" };
      },
    };
    const mailer = createMailer({
      env: {
        AVIARY_EMAIL_BACKEND: "ses",
        AVIARY_EMAIL_FROM: "Aviary <no-reply@aviary.example.com>",
      },
      client,
    });
    const result = await mailer.sendSignInCode({ to: "luna@example.com", code: "042917", minutes: 10 });
    expect(result).toMatchObject({
      messageId: "ses-message-2",
      to: "luna@example.com",
      subject: "Your Aviary sign-in code",
    });
    expect(sent).toHaveLength(1);
    const input = sent[0].input;
    expect(input.Destination.ToAddresses).toEqual(["luna@example.com"]);
    expect(input.Content.Simple.Body.Text.Data).toContain("042917");
    expect(input.Content.Simple.Body.Text.Data).toContain("10 minutes");
    expect(input.Content.Simple.Body.Html.Data).toContain("042917");
  });

  it("wraps SES refusals in a readable error", async () => {
    const client = {
      send: async () => {
        throw new Error("MessageRejected: Email address is not verified");
      },
    };
    const mailer = createMailer({
      env: { AVIARY_EMAIL_BACKEND: "ses", AVIARY_EMAIL_FROM: "Aviary <no-reply@aviary.example.com>" },
      client,
    });
    await expect(mailer.sendSignIn({ to: "luna@example.com", link: "https://x" })).rejects.toThrow(
      /SES could not send the sign-in email: MessageRejected/,
    );
  });
});
