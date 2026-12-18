import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Elysia } from "elysia";
import { aluuOutcome, extractAluuPlayerName, verifyAluuSignature } from "../../libs/aluu";
import { alertKindFor } from "../../libs/telegram-orders";
import { errorHandler } from "../../plugins/error-handler";
import { validateProviderConfig } from "../products/service";
import { aluuFeature } from "./index";
import { aluuPlayerFromCredentials, hasAluuUserIdField } from "./player";

const SECRET = "test-aluu-secret";
const sign = (timestamp: string, body: string, secret = SECRET) =>
  createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

describe("Aluu webhook signature", () => {
  const body = JSON.stringify({ success: true, data: { orderid: "ORD-1", status: "successful" } });
  const now = 1_800_000_000_000;
  const ts = String(now / 1000);

  test("accepts Aluu's HMAC over timestamp.body", () => {
    expect(verifyAluuSignature({ rawBody: body, timestamp: ts, signature: sign(ts, body), secret: SECRET, now })).toBe(true);
  });

  test("rejects a changed body, wrong secret, malformed signature or stale timestamp", () => {
    const good = sign(ts, body);
    expect(verifyAluuSignature({ rawBody: `${body} `, timestamp: ts, signature: good, secret: SECRET, now })).toBe(false);
    expect(verifyAluuSignature({ rawBody: body, timestamp: ts, signature: sign(ts, body, "other"), secret: SECRET, now })).toBe(false);
    // Different length: must be refused, not throw.
    expect(verifyAluuSignature({ rawBody: body, timestamp: ts, signature: "abc", secret: SECRET, now })).toBe(false);
    const old = String(now / 1000 - 301);
    expect(verifyAluuSignature({ rawBody: body, timestamp: old, signature: sign(old, body), secret: SECRET, now })).toBe(false);
  });

  test("refuses everything when no secret is configured", () => {
    expect(verifyAluuSignature({ rawBody: body, timestamp: ts, signature: sign(ts, body, ""), secret: "", now })).toBe(false);
  });

  test("the webhook route answers 401 to an unsigned call", async () => {
    const app = new Elysia().use(errorHandler).use(aluuFeature);
    const res = await app.handle(new Request("http://localhost/integrations/aluu/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }));
    expect(res.status).toBe(401);
  });
});

describe("Aluu order states", () => {
  test("maps Aluu statuses to outcomes", () => {
    expect(aluuOutcome("successful")).toBe("successful");
    expect(aluuOutcome("FAILED")).toBe("failed");
    expect(aluuOutcome("refunded")).toBe("failed");
    expect(aluuOutcome("pending")).toBe("pending");
    expect(aluuOutcome("processing")).toBe("pending");
    expect(aluuOutcome(undefined)).toBe("pending");
  });

  test("paid Aluu orders get their own Telegram alert", () => {
    expect(alertKindFor({ productType: "digital-service", status: "processing", provider: "aluu" })).toBe("provider");
    expect(alertKindFor({ productType: "digital-service", status: "processing", provider: null })).toBe("manual");
  });
});

describe("Aluu player check", () => {
  test("reads the in-game name from the different answer shapes", () => {
    expect(extractAluuPlayerName({ success: true, data: { nickname: "Kai" } })).toBe("Kai");
    expect(extractAluuPlayerName({ success: true, message: "Validated successfully: Kxaizzz" })).toBe("Kxaizzz");
    expect(extractAluuPlayerName({ success: true })).toBe(true);
    expect(extractAluuPlayerName({ success: false, message: "Invalid" })).toBeNull();
    expect(extractAluuPlayerName({ valid: "invalid" })).toBeNull();
    expect(extractAluuPlayerName({ success: true, name: "NA" })).toBe(true);
  });

  test("maps checkout fields to Aluu's userid / serverid / charname", () => {
    expect(aluuPlayerFromCredentials({ userid: " 123 ", serverid: "45" })).toEqual({ userid: "123", serverid: "45", charname: "" });
    expect(aluuPlayerFromCredentials({ playerId: 9, zoneId: "8" })).toEqual({ userid: "9", serverid: "8", charname: "" });
    expect(hasAluuUserIdField([{ name: "zoneid" }])).toBe(false);
    expect(hasAluuUserIdField([{ name: "userid" }])).toBe(true);
  });
});

describe("Aluu product setup", () => {
  const valid = {
    type: "digital-service" as const,
    provider: "aluu" as const,
    providerGameCode: "mlbb",
    cost: [{ id: "p1", providerSku: "86" }, { id: "p2", isActive: false }],
    fields: [{ name: "userid" }, { name: "serverid" }],
  };

  test("accepts a complete Aluu product; manual products skip the check", () => {
    expect(() => validateProviderConfig(valid)).not.toThrow();
    expect(() => validateProviderConfig({ provider: "manual" })).not.toThrow();
  });

  test("refuses an Aluu product that couldn't be delivered", () => {
    expect(() => validateProviderConfig({ ...valid, providerGameCode: "" })).toThrow("Select the Aluu game");
    expect(() => validateProviderConfig({ ...valid, cost: [{ id: "p1" }] })).toThrow("Select an Aluu package for: p1");
    expect(() => validateProviderConfig({ ...valid, fields: [{ name: "serverid" }] })).toThrow("userid");
    expect(() => validateProviderConfig({ ...valid, type: "account" })).toThrow("digital-service");
  });
});
