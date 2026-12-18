import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { env } from "../../config/env";
import { db } from "../../db/client";
import { orders, type Order } from "../../db/schema/orders";
import { products } from "../../db/schema/products";
import {
  AluuError,
  aluuOutcome,
  createAluuOrder,
  isAluuConfigured,
  trackAluuOrder,
  verifyAluuSignature,
  type AluuOrder,
  type AluuOutcome,
} from "../../libs/aluu";
import { badRequest, unauthorized } from "../../libs/http-error";
import { recordOrderLog } from "../order-logs/log";
import { syncOrderNotification } from "../orders/notify";
import { sendOrderText } from "../../libs/telegram-orders";
import { aluuPlayerFromCredentials } from "./player";

const PROVIDER = "aluu";
// Sending is retried this many times while Aluu can't be reached; after that the order waits for an admin.
const MAX_DISPATCH_ATTEMPTS = 6;
// An order already at Aluu is asked about this often when its webhook hasn't come.
const TRACK_INTERVAL_MS = 3 * 60_000;
// A send that failed for a temporary reason is retried after this long.
const RETRY_INTERVAL_MS = 60_000;
const SWEEP_BATCH = 20;

/** Where Aluu posts final order states. Must reach this backend directly from the internet. */
export const aluuWebhookUrl = () => `${env.API_PUBLIC_URL || env.FRONTEND_URL}/api/v1/integrations/aluu/webhook`;

/** Locks an Aluu order that is still waiting on delivery and applies Aluu's final answer to it. */
async function settleAluuOrder(orderId: string, outcome: Exclude<AluuOutcome, "pending">, detail: {
  reason: string;
  source: string;
  aluu?: AluuOrder | null;
}) {
  const result = await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update").limit(1);
    if (!order || order.provider !== PROVIDER) return null;

    const providerStatus = detail.aluu?.status || outcome;
    if (order.status !== "processing") {
      // Closed by an admin in the meantime (e.g. cancelled and refunded). Keep Aluu's answer for the record only.
      await tx.update(orders).set({ providerStatus, providerSyncedAt: new Date() }).where(eq(orders.id, order.id));
      await recordOrderLog({
        orderId: order.id,
        action: "ALUU_RESULT_AFTER_CLOSE",
        performedBy: detail.source,
        details: { orderStatus: order.status, aluuStatus: providerStatus, aluu: detail.aluu ?? null },
      }, tx);
      return null;
    }

    const now = new Date();
    const delivery = {
      provider: PROVIDER,
      reference: detail.aluu?.reference || order.providerReference || null,
      providerOrderId: detail.aluu?.provider_order_id || null,
      playerName: detail.aluu?.username || null,
    };
    const [updated] = await tx
      .update(orders)
      .set(outcome === "successful"
        ? { status: "completed", fulfilledAt: now, deliveryData: delivery, providerStatus, providerSyncedAt: now, updatedAt: now }
        : {
            status: "failed",
            refundRequired: true,
            notes: `Refund required (manual). Aluu: ${detail.reason}`,
            providerStatus,
            providerSyncedAt: now,
            updatedAt: now,
          })
      .where(eq(orders.id, order.id))
      .returning();
    await recordOrderLog({
      orderId: order.id,
      action: outcome === "successful" ? "ALUU_DELIVERED" : "ALUU_FAILED",
      performedBy: detail.source,
      details: { reason: detail.reason, aluu: detail.aluu ?? null, ...(outcome === "failed" && { refundRequired: true }) },
    }, tx);
    return updated;
  });

  if (result) await syncOrderNotification(result);
  return result;
}

/** Records a non-final Aluu state on the order. */
async function markAluuProgress(order: Order, aluu: AluuOrder) {
  await db
    .update(orders)
    .set({
      // Any value marks the order as sent; Aluu's reference is preferred, the order number is the fallback.
      providerReference: aluu.reference || order.providerReference || aluu.orderid || order.orderNumber,
      providerStatus: aluu.status || "pending",
      providerSyncedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(orders.id, order.id), eq(orders.status, "processing")));
}

/** Applies whatever Aluu says about an order: final states settle it, anything else is recorded as progress. */
async function applyAluuState(order: Order, aluu: AluuOrder, source: string) {
  const outcome = aluuOutcome(aluu.status);
  if (outcome === "pending") return markAluuProgress(order, aluu);
  await settleAluuOrder(order.id, outcome, {
    reason: outcome === "successful" ? "Delivered" : `Aluu reported the order as ${aluu.status}`,
    source,
    aluu,
  });
}

/**
 * Sends a paid Aluu order to Aluu. Safe to call more than once: `partner_orderid` is the order number, so a
 * repeat is answered with 409 and the existing Aluu order is picked up instead of buying twice.
 */
export async function dispatchAluuOrder(orderId: string, source = "Payment verification") {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order || order.provider !== PROVIDER || order.status !== "processing" || order.providerReference) return;

  const [product] = order.productId
    ? await db
        .select({ providerGameCode: products.providerGameCode, cost: products.cost })
        .from(products)
        .where(eq(products.id, order.productId))
        .limit(1)
    : [];
  const sku = product?.cost.find((item) => item.id === order.packageId)?.providerSku?.trim();
  const player = aluuPlayerFromCredentials(order.credentials);
  const problem = !product?.providerGameCode
    ? "The product has no Aluu game selected"
    : !sku
      ? "The package has no Aluu package selected"
      : !player.userid
        ? "The order has no player ID"
        : !isAluuConfigured()
          ? "Aluu is not configured on the server"
          : null;
  if (problem) {
    // Nothing Aluu can do: the admin delivers by hand or refunds. The Telegram alert stays open for that.
    await db
      .update(orders)
      .set({ providerStatus: "needs_admin", providerSyncedAt: new Date(), notes: `Aluu not sent: ${problem}`, updatedAt: new Date() })
      .where(eq(orders.id, order.id));
    await recordOrderLog({ orderId: order.id, action: "ALUU_NOT_SENT", performedBy: source, details: { reason: problem } });
    await alertAdmin(order, `Not sent to Aluu: ${problem}. Deliver by hand or cancel and refund.`);
    return;
  }

  // Count the attempt before calling out, so a crash mid-call still counts.
  const [claimed] = await db
    .update(orders)
    .set({ providerAttempts: sql`${orders.providerAttempts} + 1`, providerStatus: "sending", providerSyncedAt: new Date() })
    .where(and(eq(orders.id, order.id), eq(orders.status, "processing"), isNull(orders.providerReference)))
    .returning();
  if (!claimed) return;

  const request = {
    game: product!.providerGameCode!,
    denom: sku!,
    userid: player.userid,
    serverid: player.serverid,
    charname: player.charname,
    partnerOrderId: order.orderNumber,
    webhookUrl: aluuWebhookUrl(),
  };

  try {
    const aluu = await createAluuOrder(request);
    await recordOrderLog({ orderId: order.id, action: "ALUU_ORDER_SENT", performedBy: source, details: { request, response: aluu } });
    await applyAluuState(claimed, aluu, "Aluu create");
  } catch (error) {
    const aluuError = error instanceof AluuError ? error : new AluuError(String(error), 0);

    if (aluuError.status === 409) {
      // Already sent earlier (a lost response or a restart): follow that order instead.
      await recordOrderLog({ orderId: order.id, action: "ALUU_ORDER_ALREADY_SENT", performedBy: source, details: { request } });
      await trackOrder(claimed, source);
      return;
    }

    await recordOrderLog({
      orderId: order.id,
      action: "ALUU_SEND_ERROR",
      performedBy: source,
      details: { request, status: aluuError.status, message: aluuError.message, response: aluuError.body ?? null },
    });

    if (!aluuError.retryable) {
      await settleAluuOrder(order.id, "failed", { reason: aluuError.message, source });
      return;
    }
    const giveUp = claimed.providerAttempts >= MAX_DISPATCH_ATTEMPTS;
    await db
      .update(orders)
      .set({
        providerStatus: giveUp ? "needs_admin" : "retry",
        providerSyncedAt: new Date(),
        ...(giveUp && { notes: `Aluu could not be reached after ${claimed.providerAttempts} attempts: ${aluuError.message}` }),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, order.id));
    if (giveUp) await alertAdmin(order, `Aluu could not be reached after ${claimed.providerAttempts} attempts. Deliver by hand or cancel and refund.`);
  }
}

/** Best-effort Telegram note to the order chat about an order that needs a person. */
async function alertAdmin(order: Order, text: string) {
  await sendOrderText(`⚠️ <b>Order #${order.orderNumber}</b>\n${text}`).catch((error) =>
    console.error(`Telegram alert failed for ${order.orderNumber}:`, error));
}

/** Asks Aluu for the order's current state (used when the webhook is late or lost). */
async function trackOrder(order: Order, source: string) {
  try {
    const aluu = await trackAluuOrder(order.orderNumber);
    await applyAluuState(order, aluu, source);
  } catch (error) {
    const aluuError = error instanceof AluuError ? error : new AluuError(String(error), 0);
    if (aluuError.status === 404) {
      // Aluu has no such order: it was never created, so it can be sent again.
      await db
        .update(orders)
        .set({ providerReference: null, providerStatus: "retry", providerSyncedAt: new Date() })
        .where(eq(orders.id, order.id));
      return;
    }
    await db.update(orders).set({ providerSyncedAt: new Date() }).where(eq(orders.id, order.id));
    console.error(`Aluu track failed for ${order.orderNumber}:`, aluuError.message);
  }
}

/**
 * Webhook from Aluu with an order's final state. The signature is checked over the raw body, and the order is
 * matched by its order number (`partner_orderid`).
 */
export async function handleAluuWebhook(rawBody: string, headers: Headers) {
  const valid = verifyAluuSignature({
    rawBody,
    timestamp: headers.get("x-webhook-timestamp"),
    signature: headers.get("x-webhook-signature"),
  });
  if (!valid) throw unauthorized("Invalid Aluu webhook signature");

  let payload: { data?: AluuOrder } | null = null;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw badRequest("Invalid Aluu webhook body");
  }
  const aluu = payload?.data;
  if (!aluu?.orderid) throw badRequest("Aluu webhook has no orderid");

  const [order] = await db.select().from(orders).where(eq(orders.orderNumber, aluu.orderid)).limit(1);
  if (!order || order.provider !== PROVIDER) {
    console.warn(`Aluu webhook for unknown order ${aluu.orderid}`);
    return { received: true };
  }
  await recordOrderLog({ orderId: order.id, action: "ALUU_WEBHOOK", performedBy: "Aluu webhook", details: { aluu } });
  await applyAluuState(order, aluu, "Aluu webhook");
  return { received: true };
}

/**
 * Background sweep: sends Aluu orders that were never sent (restart, Aluu down) and asks Aluu about orders whose
 * webhook hasn't come.
 */
export async function syncOpenAluuOrders() {
  if (!isAluuConfigured()) return;
  const now = Date.now();
  const open = await db
    .select()
    .from(orders)
    .where(and(
      eq(orders.provider, PROVIDER),
      eq(orders.status, "processing"),
      or(isNull(orders.providerStatus), sql`${orders.providerStatus} <> 'needs_admin'`),
      or(isNull(orders.providerSyncedAt), lt(orders.providerSyncedAt, new Date(now - RETRY_INTERVAL_MS))),
    ))
    .orderBy(asc(orders.providerSyncedAt))
    .limit(SWEEP_BATCH);

  for (const order of open) {
    try {
      if (!order.providerReference) {
        await dispatchAluuOrder(order.id, "Aluu sweeper");
      } else if (!order.providerSyncedAt || now - order.providerSyncedAt.getTime() >= TRACK_INTERVAL_MS) {
        await trackOrder(order, "Aluu sweeper");
      }
    } catch (error) {
      console.error(`Aluu sync failed for ${order.orderNumber}:`, error);
    }
  }
}
