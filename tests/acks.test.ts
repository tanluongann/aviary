import { describe, expect, it } from "vitest";
import {
  acknowledgeError,
  cleanAcks,
  errorSignature,
  hydrateAcks,
  isErrorAcknowledged,
  mergeAcks,
  readAcks,
  sameAcks,
  writeAcks,
} from "../src/lib/acks";
import type { SessionError } from "../src/types";

const T0 = "2026-12-16T08:00:00.000Z";
const error = (over: Partial<SessionError> = {}): SessionError => ({
  message: "Insufficient Balance",
  code: "QUOTA",
  turn: 4,
  at: T0,
  ...over,
});
const SCOPE = "maple/dsh-agent-host:9206|sess-0004";

describe("acknowledged failed turns", () => {
  it("gives each failure its own signature, using the row time when the error has none", () => {
    expect(errorSignature(error())).toBe(errorSignature(error()));
    expect(errorSignature(error({ at: "2026-12-16T09:00:00.000Z" }))).not.toBe(errorSignature(error()));
    expect(errorSignature(error({ message: "another failure" }))).not.toBe(errorSignature(error()));
    expect(errorSignature(undefined)).toBeUndefined();
    expect(errorSignature({ message: "no time" }, T0)).toBe(errorSignature({ message: "no time" }, T0));
    expect(errorSignature({ message: "no time" }, T0)).not.toBe(errorSignature({ message: "no time" }, "2026-12-16T09:00:00.000Z"));
  });

  it("dismisses only the acknowledged failure", () => {
    let acks = {};
    expect(isErrorAcknowledged(acks, SCOPE, error())).toBe(false);
    acks = acknowledgeError(acks, SCOPE, error());
    expect(isErrorAcknowledged(acks, SCOPE, error())).toBe(true);
    expect(isErrorAcknowledged(acks, "another|scope", error())).toBe(false);
    // a new failed turn has a new time and alerts again
    expect(isErrorAcknowledged(acks, SCOPE, error({ at: "2026-12-16T09:00:00.000Z" }))).toBe(false);
    // acknowledging the same failure twice is a no-op
    expect(acknowledgeError(acks, SCOPE, error())).toBe(acks);
  });

  it("caches per person, and folds the bridge's copy in as a union", () => {
    expect(readAcks()).toEqual({});
    expect(readAcks("avery")).toEqual({});
    writeAcks(acknowledgeError({}, SCOPE, error()), "avery");
    expect(readAcks("avery")[SCOPE]).toHaveLength(1);
    expect(readAcks("diana")).toEqual({});
    const phone = acknowledgeError({}, SCOPE, error({ at: "2026-12-16T09:00:00.000Z" }));
    const merged = hydrateAcks("avery", phone);
    expect(merged[SCOPE]).toHaveLength(2);
    expect(readAcks("avery")).toEqual(merged);
  });

  it("merges clean signatures and drops malformed ones", () => {
    const a = acknowledgeError({}, SCOPE, error());
    const b = acknowledgeError({}, SCOPE, error({ at: "2026-12-16T09:00:00.000Z" }));
    expect(mergeAcks(a, b)[SCOPE]).toHaveLength(2);
    expect(sameAcks(mergeAcks(a, b), mergeAcks(b, a))).toBe(true);
    expect(
      cleanAcks({
        [SCOPE]: [errorSignature(error()), errorSignature(error()), 42, "", "x".repeat(2000)],
        empty: [],
        bad: "nope",
      }),
    ).toEqual({ [SCOPE]: [errorSignature(error())] });
    window.localStorage.setItem("aviary.user.avery.acks", "{not json");
    expect(readAcks("avery")).toEqual({});
  });
});
