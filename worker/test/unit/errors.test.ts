import { describe, expect, it } from "vitest";
import { CjError, SAFE_MESSAGE, classify } from "../../src/cj/errors.js";
import { extractPoints, parseExpiry, EnvelopeSchema } from "../../src/cj/schemas.js";

describe("CJ error table", () => {
  it.each([
    [{ httpStatus: 200, code: 1600001 }, "invalid_credentials"],
    [{ httpStatus: 200, code: "1600003" }, "refresh_invalid"],
    [{ httpStatus: 200, code: 1600004 }, "invalid_credentials"],
    [{ httpStatus: 200, code: 1600005 }, "invalid_credentials"],
    [{ httpStatus: 200, code: 1600006 }, "invalid_credentials"],
    [{ httpStatus: 200, code: 1600008 }, "invalid_credentials"],
    [{ httpStatus: 200, code: 1601000 }, "invalid_credentials"],
    [{ httpStatus: 200, code: 1600014 }, "suspended"],
    [{ httpStatus: 200, code: 1600200 }, "rate_limit"],
    [{ httpStatus: 200, code: 1600201 }, "quota"],
    [{ httpStatus: 200, code: 16900500 }, "quota"],
    [{ httpStatus: 200, code: 1604000 }, "quota"],
    [{ httpStatus: 429 }, "quota"],
    [{ httpStatus: 200, code: 1600301 }, "transient"],
    [{ httpStatus: 503 }, "transient"],
    [{ httpStatus: 408 }, "transient"],
    [{ httpStatus: 200, code: 1602001 }, "not_found"],
    [{ httpStatus: 400 }, "our_bug"],
    [{ httpStatus: 401 }, "invalid_credentials"],
    [{ httpStatus: 403 }, "unknown"],
    [{ httpStatus: 200, code: 999999 }, "unknown"],
    [{ httpStatus: 200, code: 1600100, message: "one ip limit 3 users, Your Ip is 1.2.3.4" }, "ip_limit"],
    [{ httpStatus: 429, code: 1600200 }, "rate_limit"],
  ] as const)("%j -> %s", (input, action) => expect(classify(input)).toBe(action));

  it("the IP-limit text is matched by message, not code", () => expect(classify({ httpStatus: 200, code: 12345, message: "ONE IP LIMIT 3 USERS" })).toBe("ip_limit"));
  it("CjError carries only static safe text (never CJ's message, which can echo our IP)", () => {
    const e = new CjError("ip_limit", { code: "1600100", detail: "one ip limit 3 users, Your Ip is [ip]" });
    expect(e.message).toBe(SAFE_MESSAGE.ip_limit); expect(e.message).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

describe("response schemas", () => {
  it("reads pointsInfo from the top level, from data, and from strings", () => {
    expect(extractPoints(EnvelopeSchema.parse({ pointsInfo: { usedToday: 10, remaining: 90, total: 100 } }))).toEqual({ used: 10, remaining: 90, total: 100 });
    expect(extractPoints(EnvelopeSchema.parse({ data: { pointsInfo: { usedToday: "10", remaining: "90", total: "100" } } }))).toEqual({ used: 10, remaining: 90, total: 100 });
  });
  it("ignores partial or malformed pointsInfo", () => {
    expect(extractPoints(EnvelopeSchema.parse({ pointsInfo: { remaining: 5 } }))).toBeUndefined();
    expect(extractPoints(EnvelopeSchema.parse({ pointsInfo: { usedToday: -1, remaining: 1, total: 2 } }))).toBeUndefined();
    expect(extractPoints(EnvelopeSchema.parse({}))).toBeUndefined();
  });
  it("accepts unknown extra fields (CJ docs conflict)", () => expect(() => EnvelopeSchema.parse({ code: 200, createrTime: "x", whatever: { a: 1 } })).not.toThrow());
  it("parseExpiry accepts plausible dates and rejects nonsense", () => {
    const now = Date.parse("2026-11-19T00:00:00Z");
    expect(parseExpiry("2027-05-18T09:16:33+08:00", now)).toBeInstanceOf(Date);
    expect(parseExpiry("1999-01-01", now)).toBeUndefined();
    expect(parseExpiry("2099-01-01", now)).toBeUndefined();
    expect(parseExpiry("garbage", now)).toBeUndefined();
    expect(parseExpiry(undefined, now)).toBeUndefined();
  });
});
