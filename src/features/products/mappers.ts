import type { ProductCostItem } from "../../db/schema/products";

export interface HomepageProductDto {
  id: string;
  slug: string;
  name: string;
  nameKh: string | null;
  image: string;
  type: "topup" | "digital-service" | "account";
  region: string | null;
  isHot: boolean;
  isPopular: boolean;
  inStock: boolean;
  minPrice: string | null;
  originalPrice: string | null;
  /** When true the card opens `link` directly instead of the product page. */
  isLink: boolean;
  link: string | null;
}

interface HomepageProductRow {
  id: string;
  slug: string;
  name: string;
  nameKh: string | null;
  image: string;
  type: "topup" | "digital-service" | "account";
  region: string | null;
  isHot: boolean;
  isPopular: boolean;
  stock: boolean;
  cost: ProductCostItem[];
  isLink: boolean;
  link: string | null;
}

/** Storefront card: the cheapest purchasable package decides the displayed price and stock state. */
export function toHomepageProduct(product: HomepageProductRow): HomepageProductDto {
  const purchasable = product.cost.filter((item) => item.isActive !== false
    && item.inStock !== false
    && item.inventoryAvailable !== false
    && (item.stock ?? 1) > 0);
  const cheapest = purchasable
    .map((item) => ({ item, value: Number(item.price) }))
    .filter(({ value }) => Number.isFinite(value))
    .sort((a, b) => a.value - b.value)[0]?.item;

  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    nameKh: product.nameKh,
    image: product.image,
    type: product.type,
    region: product.region,
    isHot: product.isHot,
    isPopular: product.isPopular,
    // A direct link product has no packages to buy; it stays clickable while the admin keeps it in stock.
    inStock: product.stock && (purchasable.length > 0 || (product.isLink && Boolean(product.link))),
    minPrice: cheapest?.price ?? null,
    originalPrice: cheapest?.costPrice ?? null,
    isLink: product.isLink && Boolean(product.link),
    link: product.isLink ? product.link : null,
  };
}

/** Cost items store prices as strings; the dashboard may send numbers. */
export function normalizeCostItems<T extends { price: string | number; costPrice?: string | number | null }>(
  items: T[],
): (Omit<T, "price" | "costPrice"> & { price: string; costPrice?: string })[] {
  return items.map(({ price, costPrice, ...rest }) => ({
    ...rest,
    price: String(price),
    ...(costPrice !== undefined && costPrice !== null && { costPrice: String(costPrice) }),
  }));
}

/** Supplier details, stock counts and bookkeeping that only the dashboard needs. */
type StorefrontHidden = "provider" | "providerGameCode" | "spinCostIds" | "isDeleted";

/**
 * What a customer may see of a product. The supplier (Aluu), its game code and package codes, exact account stock and
 * spin bookkeeping stay on the server; the page gets two plain flags instead: whether the player name is checked, and
 * whether delivery is instant (Aluu top-ups and stock accounts).
 */
export function toStorefrontProduct<
  T extends { type: string; provider?: string | null; providerGameCode?: string | null; cost: ProductCostItem[] } & Record<string, unknown>,
>(product: T) {
  const { provider, providerGameCode, spinCostIds: _spin, isDeleted: _deleted, ...rest } = product as T & Record<StorefrontHidden, unknown>;
  const gameCode = typeof providerGameCode === "string" ? providerGameCode.trim() : "";
  return {
    ...rest,
    cost: product.cost.map(({ providerSku: _sku, availableStock: _stock, ...item }) => item),
    playerCheck: product.type === "topup" && Boolean(gameCode) && gameCode !== "custom",
    instantDelivery: provider === "aluu" || product.type === "account",
  };
}
