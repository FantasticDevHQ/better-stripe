import type {
  StripeComponentCheckoutSession,
  StripeComponentPayment,
  SyncTriggerCtx,
  SyncTriggers,
} from "../types.js";

type Dispatch<T> = (
  ctx: SyncTriggerCtx,
  newDoc: T,
  oldDoc: T | null,
) => Promise<void>;

/** Fire `onCompleted` exactly once: on the transition into "complete". */
export function announceCheckout(
  onCompleted: NonNullable<SyncTriggers["checkoutSession"]>["onCompleted"],
): Dispatch<StripeComponentCheckoutSession> | undefined {
  if (!onCompleted) return undefined;
  return async (ctx, newDoc, oldDoc) => {
    if (newDoc.status === "complete" && oldDoc?.status !== "complete")
      await onCompleted(ctx, newDoc);
  };
}

/**
 * Fire `onCreate` exactly once: at the payment's first outcome. A row that is
 * still in progress (3D Secure, bank debit) is not a payment yet.
 */
export function announcePayment(
  onCreate: NonNullable<SyncTriggers["payment"]>["onCreate"],
): Dispatch<StripeComponentPayment> | undefined {
  if (!onCreate) return undefined;
  return async (ctx, newDoc, oldDoc) => {
    if (!newDoc.isAwaitingOutcome && (!oldDoc || oldDoc.isAwaitingOutcome))
      await onCreate(ctx, newDoc);
  };
}
