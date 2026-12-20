import type { ProductCostItem } from "../../db/schema/products";
import { getAluuBalance, isAluuConfigured, listAluuProducts, type AluuProduct } from "../../libs/aluu";

/**
 * Aluu top-ups can only be sold while the Aluu wallet can pay for them. A package is out of stock when the wallet
 * balance is below its Aluu price (so a 0 balance takes every Aluu package out of stock), or when Aluu marks it out of
 * stock. Balance and prices are cached briefly; when Aluu can't be reached, stock is left as the owner set it.
 */
const BALANCE_TTL_MS = 60_000;
const PRICES_TTL_MS = 10 * 60_000;
const FAILED_TTL_MS = 30_000;

type Cached<T> = { value: T; expiresAt: number; pending?: Promise<T> };
let balanceCache: Cached<number | null> | null = null;
const priceCache = new Map<string, Cached<Map<string, AluuProduct> | null>>();

async function cached<T>(entry: Cached<T> | null | undefined, store: (entry: Cached<T>) => void, load: () => Promise<T>, ttl: number, failed: T) {
  const now = Date.now();
  if (entry && entry.expiresAt > now) return entry.value;
  if (entry?.pending) return entry.pending;
  const pending = load()
    .then((value) => {
      store({ value, expiresAt: Date.now() + ttl });
      return value;
    })
    .catch((error) => {
      console.warn("Aluu availability lookup failed:", error instanceof Error ? error.message : error);
      store({ value: failed, expiresAt: Date.now() + FAILED_TTL_MS });
      return failed;
    });
  store({ value: entry?.value ?? failed, expiresAt: 0, pending });
  return pending;
}

/** The Aluu wallet balance, or null when unknown (not configured or Aluu unreachable). */
export function aluuWalletBalance() {
  if (!isAluuConfigured()) return Promise.resolve(null);
  return cached(balanceCache, (e) => (balanceCache = e), async () => Number((await getAluuBalance()).wallet_balance), BALANCE_TTL_MS, null);
}

function aluuPackagesFor(gameCode: string) {
  return cached(
    priceCache.get(gameCode),
    (e) => priceCache.set(gameCode, e),
    async () => new Map((await listAluuProducts(gameCode)).map((p) => [p.Pack, p])),
    PRICES_TTL_MS,
    null,
  );
}

/** Whether Aluu can deliver this package right now: false (can't), true (can) or null (unknown). */
export async function aluuPackageAffordable(gameCode: string, pack: string): Promise<boolean | null> {
  const balance = await aluuWalletBalance();
  if (balance === null) return null;
  if (balance <= 0) return false;
  const aluu = (await aluuPackagesFor(gameCode))?.get(pack);
  if (!aluu) return null;
  if (aluu.stockStatus === "out_of_stock") return false;
  return !(Number.isFinite(Number(aluu.price)) && Number(aluu.price) > balance);
}

type AluuProductRow = { provider?: string | null; providerGameCode?: string | null; cost: ProductCostItem[] };

/** Marks the packages of Aluu products that the wallet can't pay for as unavailable (inventoryAvailable: false). */
export async function withAluuAvailability<T extends AluuProductRow>(rows: T[]): Promise<T[]> {
  if (!rows.some((row) => row.provider === "aluu" && row.providerGameCode)) return rows;
  return Promise.all(
    rows.map(async (row) => {
      if (row.provider !== "aluu" || !row.providerGameCode) return row;
      const cost = await Promise.all(
        row.cost.map(async (item) => {
          if (!item.providerSku) return item;
          const affordable = await aluuPackageAffordable(row.providerGameCode!, item.providerSku);
          return affordable === false ? { ...item, inventoryAvailable: false } : item;
        }),
      );
      return { ...row, cost };
    }),
  );
}
