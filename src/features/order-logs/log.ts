import { db, type Tx } from "../../db/client";
import { orderLogs, type NewOrderLog } from "../../db/schema/orderLogs";

/** Which partner an action belongs to, from its name: ALUU_* is Aluu, PAYWAY_* is ABA PayWay, the rest is the store. */
export const providerForAction = (action: string) => (action.startsWith("ALUU_") ? "aluu" : action.startsWith("PAYWAY_") ? "payway" : "system");

/** Actions that report something going wrong (failed payment or delivery, nothing sent, refund needed). */
export const FAILED_ACTION = /FAILED|ERROR|NOT_SENT|REFUND_REQUIRED/;

/**
 * Appends an audit entry; pass a transaction handle to make the entry part of the caller's transaction. Provider and
 * status come from the action name unless the caller sets them, so the API Logs filters match what happened.
 */
export const recordOrderLog = (entry: NewOrderLog, executor: Pick<Tx, "insert"> = db) =>
  executor.insert(orderLogs).values({
    ...entry,
    provider: entry.provider ?? providerForAction(entry.action),
    status: entry.status ?? (FAILED_ACTION.test(entry.action) ? "failed" : "success"),
  });
