import { Elysia, t } from "elysia";
import { and, desc, eq, ilike, notIlike, or, sql } from "drizzle-orm";
import { authPlugin } from "../../plugins/auth";
import { db } from "../../db/client";
import { orderLogs } from "../../db/schema/orderLogs";
import { ok } from "../../libs/response";
import { parsePage, toPageMeta } from "../../libs/pagination";
import { FAILED_ACTION } from "./log";

const OrderLogsQuery = t.Object({
  status: t.Optional(t.String()),
  provider: t.Optional(t.String()),
  search: t.Optional(t.String({ maxLength: 100 })),
  page: t.Optional(t.String()),
  limit: t.Optional(t.String()),
});

async function listOrderLogs(query: typeof OrderLogsQuery.static) {
  const { page, limit, offset } = parsePage(query, { defaultLimit: 25 });
  const conditions = [];
  // Older entries were all saved as provider "system" / status "success", so the action name is matched too.
  if (query.status === "failed") {
    conditions.push(or(eq(orderLogs.status, "failed"), eq(orderLogs.status, "error"), sql`${orderLogs.action} ~ ${FAILED_ACTION.source}`)!);
  } else if (query.status === "success") {
    conditions.push(and(eq(orderLogs.status, "success"), sql`${orderLogs.action} !~ ${FAILED_ACTION.source}`)!);
  } else if (query.status && query.status !== "all") {
    conditions.push(eq(orderLogs.status, query.status));
  }
  if (query.provider === "aluu" || query.provider === "payway") {
    const prefix = query.provider === "aluu" ? "ALUU_%" : "PAYWAY_%";
    conditions.push(or(eq(orderLogs.provider, query.provider), ilike(orderLogs.action, prefix))!);
  } else if (query.provider === "system") {
    conditions.push(and(eq(orderLogs.provider, "system"), notIlike(orderLogs.action, "ALUU_%"), notIlike(orderLogs.action, "PAYWAY_%"))!);
  } else if (query.provider && query.provider !== "all") {
    conditions.push(eq(orderLogs.provider, query.provider));
  }
  if (query.search) {
    const term = `%${query.search}%`;
    // Transaction, order ID, action or error text.
    conditions.push(or(ilike(orderLogs.transactionId, term), sql`${orderLogs.orderId}::text ilike ${term}`, ilike(orderLogs.action, term), ilike(orderLogs.errorMessage, term))!);
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const [items, [{ count }]] = await Promise.all([
    db.select().from(orderLogs).where(where).orderBy(desc(orderLogs.createdAt)).limit(limit).offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(orderLogs).where(where),
  ]);
  return { items, meta: toPageMeta(count, page, limit) };
}

export const orderLogsFeature = new Elysia({ prefix: "/order-logs", name: "feature.order-logs", tags: ["Orders"] })
  .use(authPlugin)
  .get(
    "/admin",
    async ({ query }) => {
      const result = await listOrderLogs(query);
      return ok(result.items, "Order logs fetched", result.meta);
    },
    { admin: true, query: OrderLogsQuery },
  );
