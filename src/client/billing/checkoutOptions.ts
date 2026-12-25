import type { SplitRecipient } from "../../component/lib/fees.js";
import type { FeeOverride } from "../types.js";

/** One requested line of a payment checkout. */
export type CheckoutLineItem = {
  stripePriceId: string;
  /** Positive integer; defaults to 1. */
  quantity?: number;
};

/** One price (any mode), or 1 to 20 line items (payment mode only). */
export type CheckoutPriceSelection =
  | { stripePriceId: string; quantity?: number; lineItems?: undefined }
  | {
      lineItems: CheckoutLineItem[];
      stripePriceId?: undefined;
      quantity?: undefined;
    };

/** Host-authorized Checkout Session request. */
export type CreateCheckoutSessionOptions = CheckoutPriceSelection & {
  idempotencyKey?: string;
  userId: string;
  orgId?: string;
  mode: "payment" | "subscription" | "setup";
  uiMode?: "embedded" | "redirect" | "custom" | "form";
  returnUrl: string;
  trialDays?: number;
  accountId?: string;
  customerEmail?: string;
  /** Seller/recipient connected account to route funds to (destination charge). */
  destinationAccountId?: string;
  /** Multiple recipients (store + affiliate[s]); >1 routes via separate charges & transfers. */
  split?: SplitRecipient[];
  /** Per-call platform fee override; falls back to the configured default. */
  fee?: FeeOverride;
  /** Charge total (minor units, all line items) for one-time payment fee computation. */
  amount?: number;
  /**
   * Card-statement suffix for a one-time platform charge: `mode: "payment"` with
   * no destination (a plain platform payment or a multi-recipient `split`).
   * Trimmed and validated against Stripe's rules. Subscription and setup modes,
   * destination charges and contradictory `sessionOverrides` are refused.
   * When omitted, the existing suffix behavior is unchanged.
   */
  statementDescriptorSuffix?: string;
  metadata?: Record<string, string>;
  sessionOverrides?: Record<string, unknown>;
};
