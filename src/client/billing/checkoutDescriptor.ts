import { validateStatementDescriptorSuffix } from "../core/descriptors.js";
import { throwStripeError } from "../errors.js";
import type { CheckoutSessionCreateParams } from "../stripe-types.js";

function refuse(message: string): never {
  throwStripeError(
    "INVALID_CONFIGURATION",
    `statementDescriptorSuffix ${message}`,
  );
}

/**
 * Validate the explicit per-request suffix. It applies only to payment-mode
 * platform charges without a destination; destination charges keep resolving
 * the store/platform suffix. Omission returns undefined and changes nothing.
 */
export function resolveExplicitSuffix(opts: {
  statementDescriptorSuffix?: string;
  mode: "payment" | "subscription" | "setup";
  destinationAccountId?: string;
}): string | undefined {
  const value: unknown = opts.statementDescriptorSuffix;
  if (value === undefined) return undefined;
  if (opts.mode !== "payment")
    refuse(
      `is only supported for payment-mode Checkout Sessions, not ${opts.mode} mode.`,
    );
  if (opts.destinationAccountId)
    refuse(
      "is not supported with a destination account; destination charges use the store's stored suffix or the platform default.",
    );
  if (typeof value !== "string") refuse("must be a string.");
  return validateStatementDescriptorSuffix(value);
}

/**
 * Add the explicit suffix to the FINAL request, after `sessionOverrides`, so a
 * nested `payment_intent_data` override cannot silently drop it. Every other
 * nested field stays as given; overrides that contradict it are refused.
 */
export function applyExplicitSuffix(
  request: CheckoutSessionCreateParams,
  suffix: string | undefined,
): CheckoutSessionCreateParams {
  if (suffix === undefined) return request;
  if (request.mode !== "payment")
    refuse("conflicts with sessionOverrides.mode.");
  const intent = request.payment_intent_data;
  if (!intent || typeof intent !== "object")
    refuse("conflicts with sessionOverrides.payment_intent_data.");
  // A destination or `on_behalf_of` changes routing or the merchant of record,
  // and Stripe refuses `statement_descriptor` on card charges.
  for (const field of [
    "transfer_data",
    "on_behalf_of",
    "statement_descriptor",
  ] as const) {
    if (intent[field] !== undefined && intent[field] !== null)
      refuse(`conflicts with sessionOverrides.payment_intent_data.${field}.`);
  }
  const nested: unknown = intent.statement_descriptor_suffix;
  if (nested !== undefined && nested !== suffix)
    refuse(
      "conflicts with sessionOverrides.payment_intent_data.statement_descriptor_suffix.",
    );
  return {
    ...request,
    payment_intent_data: { ...intent, statement_descriptor_suffix: suffix },
  };
}
