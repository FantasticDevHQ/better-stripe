import type Stripe from "stripe";

import type { StripeComponentPaymentLineItem } from "../types.js";
import { componentRef, type WebhookContext } from "./helpers.js";

/**
 * Store a completed payment checkout's line items on its payment. Checkout
 * events never embed `line_items`, so they are read from Stripe. Failures
 * propagate so the event retries; the write replaces, so retries are safe.
 */
export async function recordCheckoutLineItems(
  whCtx: WebhookContext,
  session: Stripe.Checkout.Session,
  stripeAccount?: string,
): Promise<void> {
  if (session.mode !== "payment") return;
  const stripePaymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;
  // A fully discounted checkout collects nothing and has no payment row.
  if (!stripePaymentIntentId) return;

  // Stripe caps payment sessions at 100 line items, so one page is complete.
  const { data } = await whCtx.stripe.checkout.sessions.listLineItems(
    session.id,
    { limit: 100 },
    ...(stripeAccount ? [{ stripeAccount }] : []),
  );
  const lineItems = data.map((item): StripeComponentPaymentLineItem => ({
    stripeLineItemId: item.id,
    ...(item.price ? { stripePriceId: item.price.id } : {}),
    quantity: item.quantity ?? 1,
    amountTotal: item.amount_total,
  }));
  await whCtx.ctx.runMutation(
    componentRef(whCtx.component, "connect/mutations/recordPaymentLineItems"),
    { stripePaymentIntentId, lineItems },
  );
}
