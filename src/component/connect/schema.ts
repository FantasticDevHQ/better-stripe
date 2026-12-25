import { refundCommandFields } from "../refundHistory/commandFields.js";
import { v } from "convex/values";
import { defineTable } from "convex/server";

import {
  disputeFields,
  paymentFields,
  pendingFeeRefundFields,
  pendingPaymentLineItemFields,
  payoutFields,
  refundFields,
  transferFields,
  transferPersistedFields,
  transferReversalOpFields,
} from "./validators";

/**
 * Payment intents.
 */
export const paymentsTable = defineTable(paymentFields)
  .index("by_stripe_payment_intent_id", ["stripePaymentIntentId"])
  .index("by_user_id", ["userId"])
  .index("by_account_id", ["accountId"]);

/**
 * Payouts to V2 accounts (marketplace).
 */
export const payoutsTable = defineTable({
  ...payoutFields,
  totalsRecorded: v.optional(v.literal(true)),
})
  .index("by_stripe_payout_id", ["stripePayoutId"])
  .index("by_account_id", ["accountId"])
  .index("by_status", ["status"])
  .index("by_account_totals_recorded", ["accountId", "totalsRecorded"])
  .index("by_account_status", ["accountId", "status"]);

/**
 * Fee-refund facts parked when `application_fee.refunded` outruns the
 * `payment_intent.succeeded` that creates the linked `payments` row
 * (BTS-103). One row per payment intent; consumed and deleted by
 * `upsertPayment`'s insert branch.
 */
export const pendingFeeRefundsTable = defineTable(pendingFeeRefundFields).index(
  "by_stripe_payment_intent_id",
  ["stripePaymentIntentId"],
);

/** Checkout line items parked until their `payments` row exists. */
export const pendingPaymentLineItemsTable = defineTable(
  pendingPaymentLineItemFields,
).index("by_stripe_payment_intent_id", ["stripePaymentIntentId"]);

/**
 * Refunds. Compound status indexes follow Plan 002: filtered list queries
 * use a compound index, never filter-after-take.
 */
export const refundsTable = defineTable({
  ...refundFields,
  ...refundCommandFields,
})
  .index("by_refund_command_key", ["refundCommandKey"])
  .index("by_refund_command_normalization_version", [
    "refundCommandNormalizationVersion",
  ])
  .index("by_stripe_refund_id", ["stripeRefundId"])
  .index("by_stripe_payment_intent_id", ["stripePaymentIntentId"])
  .index("by_account_id", ["accountId"])
  .index("by_status", ["status"])
  .index("by_account_id_and_status", ["accountId", "status"])
  .index("by_account_id_and_stripe_payment_intent_id", [
    "accountId",
    "stripePaymentIntentId",
  ])
  .index("by_account_id_and_stripe_payment_intent_id_and_status", [
    "accountId",
    "stripePaymentIntentId",
    "status",
  ])
  .index("by_payment_intent_id_and_status", [
    "stripePaymentIntentId",
    "status",
  ]);

/**
 * Transfers ledger (BTS-12). One row per Stripe `Transfer` for the separate
 * charges & transfers (split) flow, so earnings/payout/reversal are one read.
 */
export const transfersTable = defineTable({
  ...transferFields,
  ...transferPersistedFields,
})
  .index("by_stripe_transfer_id", ["stripeTransferId"])
  .index("by_account_totals_recorded", [
    "destinationAccountId",
    "totalsRecorded",
  ])
  .index("by_destination_account_id", ["destinationAccountId"])
  .index("by_source_charge_id", ["sourceChargeId"]);

/**
 * Reversal operation claims (BTS-63): one row per dispute/refund clawback
 * operation, recording the exact slices it reserved so at-least-once webhook
 * delivery replays byte-identical Stripe requests instead of recomputing
 * amounts from mutable ledger state.
 */
export const transferReversalOpsTable = defineTable(transferReversalOpFields)
  .index("by_operation_id", ["operationId"])
  .index("by_source_charge", ["sourceChargeId"]);

/**
 * Disputes (chargebacks). Same indexing strategy as refunds.
 */
export const disputesTable = defineTable(disputeFields)
  .index("by_stripe_dispute_id", ["stripeDisputeId"])
  .index("by_stripe_payment_intent_id", ["stripePaymentIntentId"])
  .index("by_account_id", ["accountId"])
  .index("by_status", ["status"])
  .index("by_account_id_and_status", ["accountId", "status"])
  .index("by_payment_intent_id_and_status", [
    "stripePaymentIntentId",
    "status",
  ]);
