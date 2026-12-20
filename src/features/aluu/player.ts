import { checkAluuPlayer, type AluuPlayerCheck } from "../../libs/aluu";

/**
 * Buyer-facing field names for Aluu products. The product form creates fields with exactly these names, and a few
 * older spellings are accepted so hand-made products still map.
 */
export const ALUU_FIELD_NAMES = { userid: "userid", serverid: "serverid", charname: "charname" } as const;

/** The product form's "Custom Game": a top-up with no Aluu game, so no player check and no Aluu delivery. */
export const CUSTOM_GAME = "custom";

/**
 * Manual top-ups pick from delykastore v2's fixed game list; the player check needs Aluu's code for it (v2's
 * getAluuGameCode). Aluu top-ups already store Aluu's own code, which passes through unchanged.
 */
const MANUAL_GAME_CODES: Record<string, string> = {
  freefire: "freefire_br",
  mobilelegends: "mlbb",
  pubg: "pubgm",
  honorofkings: "hok",
  genshinimpact: "genshin",
  bloodstrike: "bloodstrike",
};
export const aluuGameCodeFor = (gameCode: string) => MANUAL_GAME_CODES[gameCode.toLowerCase()] ?? gameCode;

const ALIASES = {
  userid: ["userid", "userId", "user_id", "playerId", "player_id", "uid", "gameId"],
  serverid: ["serverid", "serverId", "server_id", "zoneid", "zoneId", "zone_id", "server", "zone"],
  charname: ["charname", "charName", "char_name", "characterName", "nickname"],
} as const;

export interface AluuPlayer {
  userid: string;
  serverid: string;
  charname: string;
}

function pick(credentials: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    const value = credentials[key];
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return "";
}

/** Reads the player's IDs from the buyer's checkout fields. */
export function aluuPlayerFromCredentials(credentials: unknown): AluuPlayer {
  const values = credentials && typeof credentials === "object" ? credentials as Record<string, unknown> : {};
  return {
    userid: pick(values, ALIASES.userid),
    serverid: pick(values, ALIASES.serverid),
    charname: pick(values, ALIASES.charname),
  };
}

/** The product has a buyer field Aluu can read the player ID from. */
export const hasAluuUserIdField = (fields: { name: string }[]) =>
  fields.some((field) => (ALIASES.userid as readonly string[]).includes(field.name));

// Player checks are cached: the buyer checks the ID, then checkout checks it again, and Aluu's free checks are limited.
const CACHE_TTL_MS = 30 * 60_000;
const UNAVAILABLE_TTL_MS = 30_000;
const MAX_ENTRIES = 5_000;
const cache = new Map<string, { result: AluuPlayerCheck; expiresAt: number }>();

export async function checkAluuPlayerCached(gameCode: string, player: Pick<AluuPlayer, "userid" | "serverid">) {
  const key = `${gameCode}|${player.userid}|${player.serverid}`.toLowerCase();
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.result;

  const result = await checkAluuPlayer({ gameCode, userId: player.userid, serverId: player.serverid || undefined });
  if (cache.size >= MAX_ENTRIES) {
    for (const [entryKey, entry] of cache) if (entry.expiresAt <= now) cache.delete(entryKey);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  }
  cache.set(key, { result, expiresAt: now + (result.status === "unavailable" ? UNAVAILABLE_TTL_MS : CACHE_TTL_MS) });
  return result;
}
