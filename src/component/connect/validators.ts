import { refundCommandFields } from "../refundHistory/commandFields.js";
import { commissionExposureValidator } from "../settlement/clawbackSchema.js";
import { type Infer, v } from "convex/values";

import { feeRoutingFields, splitRecipientRoleValidator } from "../lib/fees.js";

export const paymentStatusValidator = v.union(
  v.literal("succeeded"),
  v.literal("failed"),
  v.literal("canceled"),
  v.literal("processing"),
  v.literal("requires_action"),
);
export type PaymentStatus = Infer<typeof paymentStatusValidator>;

export const payoutStatusValidator = v.union(
  v.literal("pending"),
  v.literal("paid"),
  v.literal("failed"),
  v.literal("canceled"),
  v.literal("in_transit"),
);
export type PayoutStatus = Infer<typeof payoutStatusValidator>;

/**
 * Field validators for the `payments` table.
 * Shared between the schema definition and the doc validator so the
 * two can never drift apart.
 */
/**
 * Derived refund state denormalized onto a `payments` row so consumers can
 * answer "is this payment still whole?" in a single document read. The
 * authoritative per-refund records live in the `refunds` table.
 */
export const paymentRefundStatusValidator = v.union(
  v.literal("partially_refunded"),
  v.literal("fully_refunded"),
);
export type PaymentRefundStatus = Infer<typeof paymentRefundStatusValidator>;

/** One Checkout line item recorded on the payment it was sold through. */
export const paymentLineItemValidator = v.object({
  stripeLineItemId: v.string(),
  // Absent only when Stripe no longer reports a price for the line.
  stripePriceId: v.optional(v.string()),
  quantity: v.number(),
  // Line total in minor units, after discounts and taxes.
  amountTotal: v.number(),
});

export const paymentFields = {
  stripePaymentIntentId: v.string(),
  userId: v.string(),
  orgId: v.optional(v.string()),
  accountId: v.optional(v.string()),
  amount: v.number(),
  currency: v.string(),
  status: paymentStatusValidator,
  // Cumulative refunded amount (cents) across all non-failed refunds for this PI.
  refundedAmount: v.optional(v.number()),
  // Derived flag; undefined when nothing has been refunded.
  refundStatus: v.optional(paymentRefundStatusValidator),
  // Set while the row has only seen in-progress events (`requires_action`,
  // `processing`); cleared by the first success, failure or cancellation.
  isAwaitingOutcome: v.optional(v.boolean()),
  // Recorded from the payment's completed Checkout Session, when it has one.
  lineItems: v.optional(v.array(paymentLineItemValidator)),
  ...feeRoutingFields,
  metadata: v.optional(v.any()),
};

/** Full `payments` document, including system fields. */
export const paymentDocValidator = v.object({
  _id: v.id("payments"),
  _creationTime: v.number(),
  ...paymentFields,
});

/**
 * Field validators for the `payouts` table.
 * Shared between the schema definition and the doc validator so the
 * two can never drift apart.
 */
export const payoutFields = {
  stripePayoutId: v.string(),
  accountId: v.string(),
  amount: v.number(),
  currency: v.string(),
  status: payoutStatusValidator,
  arrivalDate: v.optional(v.string()),
  method: v.optional(v.string()),
  failureCode: v.optional(v.string()),
  failureMessage: v.optional(v.string()),
  metadata: v.optional(v.any()),
};

/** Full `payouts` document, including system fields. */
export const payoutDocValidator = v.object({
  _id: v.id("payouts"),
  _creationTime: v.number(),
  ...payoutFields,
  totalsRecorded: v.optional(v.literal(true)),
});

// =============================================================================
// PENDING FEE REFUNDS (BTS-103)
// =============================================================================

/**
 * Fields for the `pendingFeeRefunds` table: a fee-refund fact parked when
 * `application_fee.refunded` arrives before its `payments` row exists (Stripe
 * doesn't guarantee webhook delivery order). Consumed and deleted by
 * `upsertPayment`'s insert branch once the row is created.
 */
export const pendingFeeRefundFields = {
  stripePaymentIntentId: v.string(),
  feeCollectedAmount: v.number(),
  feeRefundedAmount: v.number(),
};

/**
 * Fields for the `pendingPaymentLineItems` table: Checkout line items parked
 * when `checkout.session.completed` arrives before its `payments` row exists.
 * Consumed and deleted by `upsertPayment`'s insert branch.
 */
export const pendingPaymentLineItemFields = {
  stripePaymentIntentId: v.string(),
  lineItems: v.array(paymentLineItemValidator),
};

// =============================================================================
// REFUNDS
// =============================================================================

/**
 * Refund status. The Stripe SDK types `Refund.status` as `string | null`, so we
 * enumerate from the documented values (`Refunds.d.ts`):
 * `pending | requires_action | succeeded | failed | canceled`.
 */
export const refundStatusValidator = v.union(
  v.literal("pending"),
  v.literal("requires_action"),
  v.literal("succeeded"),
  v.literal("failed"),
  v.literal("canceled"),
);
export type RefundStatus = Infer<typeof refundStatusValidator>;

/** Refund reason — from the `Refund.Reason` SDK type alias. */
export const refundReasonValidator = v.union(
  v.literal("duplicate"),
  v.literal("fraudulent"),
  v.literal("requested_by_customer"),
  v.literal("expired_uncaptured_charge"),
);
export type RefundReason = Infer<typeof refundReasonValidator>;

/**
 * Field validators for the `refunds` table.
 * Shared between the schema definition and the doc validator so the
 * two can never drift apart.
 */
export const refundFields = {
  stripeRefundId: v.string(),
  // Link key to the `payments` row. Optional only for the legacy charge-only
  // flow (pre-PaymentIntents); current integrations always carry it.
  stripePaymentIntentId: v.optional(v.string()),
  stripeChargeId: v.optional(v.string()),
  accountId: v.optional(v.string()),
  amount: v.number(),
  currency: v.string(),
  status: refundStatusValidator,
  reason: v.optional(refundReasonValidator),
  failureReason: v.optional(v.string()),
  metadata: v.optional(v.any()),
};

/** Full `refunds` document, including system fields. */
export const refundDocValidator = v.object({
  _id: v.id("refunds"),
  _creationTime: v.number(),
  ...refundFields,
  ...refundCommandFields,
});

// =============================================================================
// DISPUTES
// =============================================================================

/** Dispute status — from the `Dispute.Status` SDK type alias. */
export const disputeStatusValidator = v.union(
  v.literal("warning_needs_response"),
  v.literal("warning_under_review"),
  v.literal("warning_closed"),
  v.literal("needs_response"),
  v.literal("under_review"),
  v.literal("won"),
  v.literal("lost"),
  v.literal("prevented"),
);
export type DisputeStatus = Infer<typeof disputeStatusValidator>;

/**
 * Field validators for the `disputes` table.
 * Shared between the schema definition and the doc validator so the
 * two can never drift apart.
 */
export const disputeFields = {
  stripeDisputeId: v.string(),
  stripePaymentIntentId: v.optional(v.string()),
  stripeChargeId: v.optional(v.string()),
  accountId: v.optional(v.string()),
  amount: v.number(),
  currency: v.string(),
  status: disputeStatusValidator,
  // `Dispute.reason` is typed `string` (no union) in the SDK; current documented
  // values include duplicate, fraudulent, product_not_received, etc.
  reason: v.string(),
  isChargeRefundable: v.boolean(),
  // The most recent `charge.dispute.*` event that wrote this row (e.g.
  // "funds_withdrawn", "funds_reinstated", "closed"). Lets apps react to the
  // specific financial event without inferring it from booleans.
  lastEvent: v.optional(v.string()),
  // Deadline to submit evidence (ISO), from the Stripe dispute's evidence_details.
  evidenceDueBy: v.optional(v.string()),
  // Evidence staged/submitted for this dispute (set when the seller responds).
  evidence: v.optional(v.any()),
  // The per-store statement descriptor the buyer saw, for dispute context.
  statementDescriptor: v.optional(v.string()),
  // Transfers funded by this dispute's charge (clawed back on dispute, reinstated if won).
  linkedTransferIds: v.optional(v.array(v.string())),
  metadata: v.optional(v.any()),
};

/** Full `disputes` document, including system fields. */
export const disputeDocValidator = v.object({
  _id: v.id("disputes"),
  _creationTime: v.number(),
  ...disputeFields,
});

// =============================================================================
// TRANSFERS (ledger — BTS-12)
// =============================================================================

/**
 * Lifecycle of a single `Transfer` (separate charges & transfers). Stripe
 * transfers settle immediately, so the interesting state is reversal.
 */
export const transferStatusValidator = v.union(
  v.literal("pending"),
  v.literal("paid"),
  v.literal("failed"),
  v.literal("reversed"),
);
export type TransferStatus = Infer<typeof transferStatusValidator>;

/** Denormalized reversal state, mirroring the payment refund-status pattern. */
export const transferReversalStatusValidator = v.union(
  v.literal("partially_reversed"),
  v.literal("fully_reversed"),
);
export type TransferReversalStatus = Infer<
  typeof transferReversalStatusValidator
>;

/**
 * Field validators for the `transfers` ledger table. One row per Stripe
 * `Transfer` so payout/earnings/reversal are a single read.
 */
export const transferFields = {
  stripeTransferId: v.string(),
  // The charge/invoice this transfer was funded from (`source_transaction`).
  sourceChargeId: v.optional(v.string()),
  sourceInvoiceId: v.optional(v.string()),
  destinationAccountId: v.string(),
  amount: v.number(),
  currency: v.string(),
  // store | affiliate | other — which leg of the split this is.
  role: v.optional(splitRecipientRoleValidator),
  status: transferStatusValidator,
  // Cumulative reversed amount (minor units) and derived flag.
  reversedAmount: v.optional(v.number()),
  reversalStatus: v.optional(transferReversalStatusValidator),
  // Link to the `payments` row that originated this transfer.
  paymentId: v.optional(v.string()),
  // True for transfers created to re-pay recipients after a won dispute. These
  // are audit/payout records, NOT original split legs — excluded from
  // listTransfersByCharge so they're never re-reversed or counted as a split leg.
  reinstatement: v.optional(v.boolean()),
  metadata: v.optional(v.any()),
};

/**
 * Persisted-only transfer fields, deliberately NOT part of `transferFields`
 * so `upsertTransfer` (fed by webhook payloads) can never write them: a
 * redelivered base payload must not clobber an in-flight reversal claim.
 */
export const transferPersistedFields = {
  totalsRecorded: v.optional(v.literal(true)),
  /**
   * Reversal claim frontier (BTS-63): the highest cumulative reversal amount
   * reserved by `claimReversalSlices` before money moves. Always ≥
   * `reversedAmount` while a claimed slice is unexecuted; equal once
   * confirmed. Only the claim mutation writes it.
   */
  reversalClaimedAmount: v.optional(v.number()),
};

/** Full `transfers` document, including system fields. */
export const transferDocValidator = v.object({
  _id: v.id("transfers"),
  _creationTime: v.number(),
  ...transferFields,
  ...transferPersistedFields,
});

/** One claimed reversal slice: [from, to) on the cumulative reversed axis. */
export const reversalSliceValidator = v.object({
  stripeTransferId: v.string(),
  from: v.number(),
  to: v.number(),
});

/**
 * A reversal operation's claim record (BTS-63): the slices a dispute/refund
 * operation reserved, written atomically the first time it claims. Retries
 * and redeliveries replay these exact slices — byte-identical Stripe params
 * under the same idempotency keys — instead of recomputing from mutable
 * ledger state.
 */
export const transferReversalOpFields = {
  operationId: v.string(),
  sourceChargeId: v.string(),
  slices: v.array(reversalSliceValidator),
  commissionExposure: v.optional(commissionExposureValidator),
};

/** Full `transferReversalOps` document, including system fields. */
export const transferReversalOpDocValidator = v.object({
  _id: v.id("transferReversalOps"),
  _creationTime: v.number(),
  ...transferReversalOpFields,
});

/**
 * A leg whose reversal claim is "wedged" (BTS-74): its claim frontier
 * (`reversalClaimedAmount`) sits ahead of the confirmed `reversedAmount`
 * because the operation that claimed the gap died permanently. Surfaced by the
 * ops diagnostic so a wedged leg's remaining reversal capacity can be reclaimed.
 */
export const wedgedReversalClaimValidator = v.object({
  stripeTransferId: v.string(),
  sourceChargeId: v.optional(v.string()),
  amount: v.number(),
  reversedAmount: v.number(),
  reversalClaimedAmount: v.number(),
  /** The recorded ops with an unexecuted slice on this leg (the blockers). */
  blockingOps: v.array(
    v.object({
      operationId: v.string(),
      from: v.number(),
      to: v.number(),
    }),
  ),
});
