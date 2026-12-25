import type Stripe from "stripe";

import { throwStripeError } from "../errors.js";
import type { CheckoutSessionCreateParams } from "../stripe-types.js";
import type { CheckoutLineItem } from "./checkoutOptions.js";

/** Most line items one payment checkout may request through `lineItems`. */
export const MAX_CHECKOUT_LINE_ITEMS = 20;

type LineItemSelection = {
  mode: "payment" | "subscription" | "setup";
  stripePriceId?: string;
  quantity?: number;
  lineItems?: CheckoutLineItem[];
};

function invalid(message: string): never {
  return throwStripeError("INVALID_CONFIGURATION", message);
}

/** Validate the caller's price selection and list the requested line items. */
export function requestedLineItems(
  opts: LineItemSelection,
): { price: string; quantity: number }[] {
  const { lineItems } = opts;
  if (lineItems === undefined) {
    if (!opts.stripePriceId)
      invalid("A Checkout Session requires stripePriceId or lineItems.");
    return [{ price: opts.stripePriceId, quantity: opts.quantity ?? 1 }];
  }
  if (opts.stripePriceId !== undefined || opts.quantity !== undefined)
    invalid("Pass either lineItems or stripePriceId/quantity, not both.");
  if (opts.mode !== "payment")
    invalid(
      `lineItems is only supported for payment-mode Checkout Sessions; ${opts.mode} mode takes one stripePriceId.`,
    );
  if (lineItems.length < 1 || lineItems.length > MAX_CHECKOUT_LINE_ITEMS)
    invalid(
      `A payment Checkout Session takes 1 to ${MAX_CHECKOUT_LINE_ITEMS} lineItems; received ${lineItems.length}.`,
    );
  return lineItems.map(({ stripePriceId, quantity = 1 }) => {
    if (!stripePriceId) invalid("Every line item requires a stripePriceId.");
    if (!Number.isSafeInteger(quantity) || quantity < 1)
      invalid(
        `Line item ${stripePriceId} requires a positive integer quantity.`,
      );
    return { price: stripePriceId, quantity };
  });
}

/** Overrides may not turn a subscription checkout into a multi-line one. */
export function assertSingleSubscriptionLine(
  request: CheckoutSessionCreateParams,
): void {
  if (request.mode === "subscription" && (request.line_items?.length ?? 0) > 1)
    invalid("Subscription Checkout Sessions support exactly one line item.");
}

/**
 * Whether a rendered request still carries exactly the requested line items, in
 * order. The single-price form keeps its original contract (price only), so
 * hosts can still override that line's quantity settings.
 */
export function lineItemsMatch(
  request: Stripe.Checkout.SessionCreateParams["line_items"],
  opts: LineItemSelection,
): boolean {
  const expected = requestedLineItems(opts);
  return (
    request?.length === expected.length &&
    expected.every(
      ({ price, quantity }, index) =>
        request[index]?.price === price &&
        (opts.lineItems === undefined || request[index]?.quantity === quantity),
    )
  );
}
