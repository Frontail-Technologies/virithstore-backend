import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env";

/**
 * Aluu top-up API (https://aluu.in/api/v.1). Every call sends `x-api-key`; final order states arrive on a webhook
 * signed with HMAC-SHA256 over `timestamp + "." + rawBody`.
 */

const REQUEST_TIMEOUT_MS = 15_000;
// Aluu rejects webhooks older than 5 minutes in its own examples; this side uses the same window.
const WEBHOOK_TOLERANCE_SECONDS = 300;

export interface AluuGame {
  Name: string;
  gamecode: string;
  image?: string;
  totalProducts?: number;
}

export interface AluuProduct {
  _id: string;
  name: string;
  image?: string;
  gamecode: string;
  /** The package code sent as `denom` when ordering. */
  Pack: string;
  requiresUserId?: boolean;
  requiresServerId?: boolean;
  requiresCharName?: boolean;
  price: number;
  stockStatus?: string;
}

export interface AluuServerOptions {
  requiresServerId: boolean;
  serverMode: "select" | "manual" | "none";
  servers: { value: string; label: string }[];
}

export interface AluuOrder {
  orderid: string;
  reference?: string;
  status: string;
  amount?: number;
  username?: string;
  provider_order_id?: string;
  game?: string;
  denom?: string;
  userid?: string;
  serverid?: string;
  charname?: string;
}

export interface AluuCreateOrderInput {
  game: string;
  denom: string;
  userid: string;
  serverid?: string;
  charname?: string;
  partnerOrderId: string;
  webhookUrl: string;
}

/** Aluu answered with an HTTP error. `status` 0 means the request never got an answer (network, timeout). */
export class AluuError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
    this.name = "AluuError";
  }

  /** Worth trying again later: no answer, rate limit or a server error. A 4xx means the request itself is wrong. */
  get retryable() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export const isAluuConfigured = () => Boolean(env.ALUU_API_KEY);

async function aluuRequest<T>(url: string, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
  if (!isAluuConfigured()) throw new AluuError("Aluu is not configured (ALUU_API_KEY is missing)", 0);

  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        "x-api-key": env.ALUU_API_KEY,
        ...(init.body !== undefined && { "content-type": "application/json" }),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(env.ALUU_PROXY_URL && { proxy: env.ALUU_PROXY_URL }),
    } as RequestInit);
  } catch (error) {
    throw new AluuError(`Aluu request failed: ${error instanceof Error ? error.message : String(error)}`, 0);
  }

  const payload = await response.json().catch(() => null) as { success?: boolean; message?: string } | null;
  if (!response.ok) {
    throw new AluuError(payload?.message || `Aluu responded with HTTP ${response.status}`, response.status, payload);
  }
  return payload as T;
}

const api = (path: string) => `${env.ALUU_API_URL}${path}`;

export async function getAluuBalance() {
  const res = await aluuRequest<{ data: { wallet_balance: number; currency: string } }>(api("/balance"));
  return res.data;
}

export async function listAluuGames() {
  const res = await aluuRequest<{ data: AluuGame[] }>(api("/games"));
  return res.data ?? [];
}

export async function listAluuProducts(gameCode: string) {
  const res = await aluuRequest<{ data: AluuProduct[] }>(api(`/products/${encodeURIComponent(gameCode)}`));
  return res.data ?? [];
}

export async function getAluuServerOptions(gameCode: string): Promise<AluuServerOptions> {
  const res = await aluuRequest<Partial<AluuServerOptions>>(api(`/server-options?gamecode=${encodeURIComponent(gameCode)}`));
  return {
    requiresServerId: Boolean(res.requiresServerId),
    serverMode: res.serverMode ?? "none",
    servers: Array.isArray(res.servers) ? res.servers : [],
  };
}

/** Places the top-up. Aluu answers 409 when `partner_orderid` was already used: the caller looks that order up. */
export async function createAluuOrder(input: AluuCreateOrderInput) {
  const res = await aluuRequest<{ success?: boolean; message?: string; data?: AluuOrder }>(api("/create"), {
    method: "POST",
    body: {
      game: input.game,
      denom: input.denom,
      userid: input.userid,
      serverid: input.serverid ?? "",
      charname: input.charname ?? "",
      partner_webhook_url: input.webhookUrl,
      partner_orderid: input.partnerOrderId,
    },
  });
  if (res.success === false || !res.data) throw new AluuError(res.message || "Aluu did not accept the order", 400, res);
  return res.data;
}

/** Asks Aluu to refresh the order from its upstream provider, then returns it. */
export async function trackAluuOrder(partnerOrderId: string) {
  const res = await aluuRequest<{ data?: AluuOrder }>(api(`/${encodeURIComponent(partnerOrderId)}/track`), { method: "POST" });
  if (!res.data) throw new AluuError("Aluu returned no order data", 502, res);
  return res.data;
}

export type AluuOutcome = "successful" | "failed" | "pending";

/** Aluu's order status as one of three outcomes. Anything unknown counts as still running. */
export function aluuOutcome(status: string | undefined | null): AluuOutcome {
  const value = String(status ?? "").trim().toLowerCase();
  if (["successful", "success", "completed", "complete", "delivered"].includes(value)) return "successful";
  if (["failed", "failure", "cancelled", "canceled", "refunded", "rejected", "error"].includes(value)) return "failed";
  return "pending";
}

/** Checks Aluu's webhook signature: hex HMAC-SHA256 of `timestamp.rawBody`, with a 5-minute freshness window. */
export function verifyAluuSignature(input: {
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
  secret?: string;
  now?: number;
}): boolean {
  const secret = input.secret ?? env.ALUU_SECRET_KEY;
  if (!secret || !input.timestamp || !input.signature) return false;
  const ts = Number(input.timestamp);
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > WEBHOOK_TOLERANCE_SECONDS) return false;

  const expected = Buffer.from(createHmac("sha256", secret).update(`${input.timestamp}.${input.rawBody}`).digest("hex"), "utf8");
  const given = Buffer.from(input.signature.trim().toLowerCase(), "utf8");
  // timingSafeEqual throws on different lengths, so compare lengths first.
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Pulls the in-game name out of Aluu's game-check answer, whose shape differs per game.
 * Returns null when the ID is not valid; `true` when it is valid but Aluu gave no name.
 */
export function extractAluuPlayerName(data: unknown): string | true | null {
  if (!data || typeof data !== "object") return null;
  const root = data as Record<string, unknown>;
  if (root.success === false || root.valid === "invalid" || root.valid === false) return null;

  const sources = [root, root.data, root.result, root.player].filter(
    (value): value is Record<string, unknown> => Boolean(value) && typeof value === "object",
  );
  const keys = ["name", "nickname", "fullname", "username", "userName", "displayName", "display_name", "player_name", "playerName"];
  for (const source of sources) {
    for (const key of keys) {
      const value = source[key];
      if (typeof value === "string" && value.trim() && value.trim().toLowerCase() !== "na") return value.trim();
    }
  }

  // e.g. { success: true, message: "Validated successfully: Kxaizzz" }
  const message = typeof root.message === "string" ? root.message : "";
  const match = message.match(/valid(?:ated)?\s+successfully:?\s*(.+)$/i);
  if (match?.[1]?.trim()) return match[1].trim();

  const valid = root.valid === "valid" || root.valid === true || root.status === "success" || root.success === true;
  return valid ? true : null;
}

export type AluuPlayerCheck =
  | { status: "valid"; name: string | null }
  | { status: "invalid"; message: string }
  /** Aluu couldn't answer (daily limit, rate limit, outage): the ID is neither confirmed nor rejected. */
  | { status: "unavailable"; message: string };

/** Looks the player up in the game. Never throws. */
export async function checkAluuPlayer(input: { gameCode: string; userId: string; serverId?: string }): Promise<AluuPlayerCheck> {
  const params = new URLSearchParams({ code: input.gameCode, characterId: input.userId });
  if (input.serverId) params.set("server_code", input.serverId);
  try {
    const data = await aluuRequest<Record<string, unknown>>(`${env.ALUU_CHECK_URL}?${params}`);
    const name = extractAluuPlayerName(data);
    if (name === null) {
      return { status: "invalid", message: (typeof data?.message === "string" && data.message) || "Invalid player ID or server" };
    }
    return { status: "valid", name: name === true ? null : name };
  } catch (error) {
    if (error instanceof AluuError && !error.retryable && error.status !== 401 && error.status !== 403) {
      const body = error.body as { message?: string } | undefined;
      return { status: "invalid", message: body?.message || "Invalid player ID or server" };
    }
    const code = (error instanceof AluuError ? (error.body as { code?: string } | undefined)?.code : undefined) ?? "";
    console.error("Aluu player check unavailable:", error instanceof Error ? error.message : error);
    return {
      status: "unavailable",
      message: code === "FREE_DAILY_LIMIT_REACHED" ? "Player check limit reached for today" : "Player check is temporarily unavailable",
    };
  }
}
