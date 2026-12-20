import type { Order } from "../../db/schema/orders";

/** What the buyer sees for their own order; delivery secrets only appear once paid. */
/** Supplier and internal keys kept off the customer's slip (Aluu's order references, the vault hold). */
const INTERNAL_DELIVERY_KEYS = new Set(["provider", "reference", "providerOrderId", "reservedAccountId"]);

/** What the customer received: account details, codes, or the player name Aluu topped up. Never supplier data. */
function customerDelivery(data: unknown) {
  if (!data || typeof data !== "object") return null;
  const visible = Object.fromEntries(
    Object.entries(data as Record<string, unknown>).filter(([key]) => !INTERNAL_DELIVERY_KEYS.has(key)),
  );
  return Object.keys(visible).length > 0 ? visible : null;
}

export function toOrderStatusDto(order: Order) {
  return {
    id: order.id,
    productId: order.productId,
    orderNumber: order.orderNumber,
    productName: order.productName,
    productImage: order.productImage,
    packageName: order.packageName,
    price: order.price,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    // Only real delivered details: never the internal `{ reservedAccountId }` placeholder.
    deliveredCredentials: order.paymentStatus === "paid" && order.status === "completed" ? customerDelivery(order.deliveryData) : null,
    refundRequired: order.refundRequired,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

/** Lookup by order number is unauthenticated, so it reveals progress only. */
export function toPublicOrderStatusDto(order: Order) {
  return {
    orderNumber: order.orderNumber,
    productName: order.productName,
    packageName: order.packageName,
    status: order.status,
    paymentStatus: order.paymentStatus,
    createdAt: order.createdAt,
  };
}

interface LiveFeedRow {
  id: string;
  orderNumber: string | null;
  productName: string;
  packageName: string;
  price: string;
  status: Order["status"];
  paymentStatus: Order["paymentStatus"];
  createdAt: Date;
}

export function toLiveFeedItem(row: LiveFeedRow) {
  const reference = row.orderNumber || row.id;
  return {
    id: row.id,
    maskedId: reference.length > 4 ? `ORD-***${reference.slice(-4)}` : `ORD-${reference}`,
    productName: row.productName,
    packageName: row.packageName,
    amount: row.price,
    status: row.status,
    paymentStatus: row.paymentStatus,
    timestamp: row.createdAt,
  };
}
