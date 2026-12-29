import { captureReversal } from "../reversalObservations/capture.js";
import { writeRefund } from "./refundWrites.js";
import {
  deferTransferFacts,
  synchronousTransferFactLimit,
} from "../financialObservations/transferBatches.js";
import { observeTransfer } from "../financialObservations/transfers.js";

import { syncCommissionTransfer } from "../settlement/clawbacks.js";
import { recordTransferReversalDefinition } from "./reversalReceipts.js";
import { claimReversalSlicesDefinition } from "./reversalClaims.js";
import { writePayout } from "./payoutWrites.js";
import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { mutation } from "../earnings/triggers.js";
import { feeRoutingFields } from "../lib/fees";
import { upsertResultValidator } from "../lib/upsertResult";
import { deriveReversalState } from "../lib/reversals";
import { paymentSeller } from "../lib/paymentSeller";
import {
  disputeFields,
  paymentStatusValidator,
  payoutFields,
  pendingPaymentLineItemFields,
  refundFields,
  transferFields,
} from "./validators";

// Payment mutations

export const upsertPayment = mutation({
  args: {
    stripePaymentIntentId: v.string(),
    userId: v.string(),
    orgId: v.optional(v.string()),
    accountId: v.optional(v.string()),
    amount: v.number(),
    currency: v.string(),
    status: paymentStatusValidator,
    ...feeRoutingFields,
    isAwaitingOutcome: v.optional(v.boolean()),
    metadata: v.optional(v.any()),
  },
  returns: upsertResultValidator,
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("payments")
      .withIndex("by_stripe_payment_intent_id", (q) =>
        q.eq("stripePaymentIntentId", args.stripePaymentIntentId),
      )
      .first();

    if (existing) {
      // Stripe never leaves these statuses, so any other status is a late event.
      const isFinal = (status: string) =>
        status === "succeeded" || status === "canceled";
      if (isFinal(existing.status) && !isFinal(args.status))
        return "stale" as const;
      // A redelivered payment_intent.succeeded carries the GROSS fee. If a
      // fee refund was already recorded (recordPaymentFeeRefund keeps
      // `collected = fee − refunded`), re-derive the net amount instead of
      // blanket-patching the refunded fee back up (BTS-63, path 3).
      const priorFeeRefunded = existing.feeRefundedAmount ?? 0;
      const patch =
        priorFeeRefunded > 0 && args.feeCollectedAmount !== undefined
          ? {
              ...args,
              feeCollectedAmount: Math.max(
                0,
                args.feeCollectedAmount - priorFeeRefunded,
              ),
            }
          : args;
      await ctx.db.patch("payments", existing._id, {
        ...patch,
        // Any outcome clears the marker; an in-progress event never adds it.
        isAwaitingOutcome:
          (args.isAwaitingOutcome && existing.isAwaitingOutcome) || undefined,
      });
    } else {
      // A fee refund may have been delivered before this row existed
      // (BTS-103, out-of-order webhook delivery) — reconcile against the
      // parked fact instead of inserting the stale gross fee.
      const pending = await ctx.db
        .query("pendingFeeRefunds")
        .withIndex("by_stripe_payment_intent_id", (q) =>
          q.eq("stripePaymentIntentId", args.stripePaymentIntentId),
        )
        .first();

      const insertArgs = pending
        ? {
            ...args,
            feeRefundedAmount: pending.feeRefundedAmount,
            ...(args.feeCollectedAmount !== undefined
              ? {
                  feeCollectedAmount: Math.max(
                    0,
                    args.feeCollectedAmount - pending.feeRefundedAmount,
                  ),
                }
              : {}),
          }
        : args;

      // Checkout line items may likewise have been delivered first.
      const pendingLines = await ctx.db
        .query("pendingPaymentLineItems")
        .withIndex("by_stripe_payment_intent_id", (q) =>
          q.eq("stripePaymentIntentId", args.stripePaymentIntentId),
        )
        .first();

      await ctx.db.insert("payments", {
        ...insertArgs,
        ...(pendingLines ? { lineItems: pendingLines.lineItems } : {}),
      });

      if (pendingLines) {
        await ctx.db.delete("pendingPaymentLineItems", pendingLines._id);
      }

      if (pending) {
        await ctx.db.delete("pendingFeeRefunds", pending._id);
      }
    }

    // A refund/dispute can arrive before the platform charge has its seller
    // routing metadata. Reconcile those case owners once routing is known.
    const sellerAccountId =
      args.destinationAccountId ?? existing?.destinationAccountId;
    if (sellerAccountId) {
      for (const table of ["refunds", "disputes"] as const) {
        const cases = await ctx.db
          .query(table)
          .withIndex("by_stripe_payment_intent_id", (q) =>
            q.eq("stripePaymentIntentId", args.stripePaymentIntentId),
          )
          .take(100);
        for (const record of cases)
          if (!record.accountId)
            await ctx.db.patch(table, record._id, {
              accountId: sellerAccountId,
            });
      }
    }

    return null;
  },
});

// Payout mutations

export const upsertPayout = mutation({
  args: payoutFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    await writePayout(ctx, args);
    return null;
  },
});

// REFUND MUTATIONS

export const upsertRefund = mutation({
  args: refundFields,
  returns: v.null(),
  handler: writeRefund,
});

/**
 * Record fee-refund state on the linked payment (BTS-34). Values are ABSOLUTE
 * cumulative totals from Stripe's `application_fee.refunded` event (never
 * incremented here), so redeliveries and createRefund-triggered duplicates
 * can't double-count.
 *
 * Stripe doesn't guarantee webhook delivery order, so this event can arrive
 * before the `payment_intent.succeeded` that creates the `payments` row. When
 * that happens the fact is durably parked in `pendingFeeRefunds` rather than
 * discarded — `upsertPayment`'s insert branch reconciles against it and
 * deletes the parked row once applied (BTS-103).
 */
export const recordPaymentFeeRefund = mutation({
  args: {
    stripePaymentIntentId: v.string(),
    /** Net fee kept by the platform: fee amount − amount refunded. */
    feeCollectedAmount: v.number(),
    /** Cumulative fee refunded so far. */
    feeRefundedAmount: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const payment = await ctx.db
      .query("payments")
      .withIndex("by_stripe_payment_intent_id", (q) =>
        q.eq("stripePaymentIntentId", args.stripePaymentIntentId),
      )
      .first();

    if (payment) {
      // `feeRefundedAmount` is a cumulative total. Keep it monotonic (mirroring
      // `recordTransferReversal`) so an out-of-order/stale redelivery can't
      // regress the refunded total or inflate the collected fee back up. The two
      // fields move together (collected = fee − refunded), so the event with the
      // larger refunded total wins both — apply nothing when the incoming event
      // is stale.
      if (args.feeRefundedAmount >= (payment.feeRefundedAmount ?? 0)) {
        await ctx.db.patch("payments", payment._id, {
          feeCollectedAmount: args.feeCollectedAmount,
          feeRefundedAmount: args.feeRefundedAmount,
        });
      }
      return null;
    }

    // No payments row yet — park the fact so upsertPayment's insert branch
    // can reconcile against it (BTS-103). Same monotonic guard as above,
    // applied against the parked row instead of the payment row.
    const pending = await ctx.db
      .query("pendingFeeRefunds")
      .withIndex("by_stripe_payment_intent_id", (q) =>
        q.eq("stripePaymentIntentId", args.stripePaymentIntentId),
      )
      .first();

    if (pending) {
      if (args.feeRefundedAmount >= pending.feeRefundedAmount) {
        await ctx.db.patch("pendingFeeRefunds", pending._id, {
          feeCollectedAmount: args.feeCollectedAmount,
          feeRefundedAmount: args.feeRefundedAmount,
        });
      }
    } else {
      await ctx.db.insert("pendingFeeRefunds", args);
    }

    return null;
  },
});

/**
 * Record a completed checkout's line items on its payment. Stripe doesn't
 * order `checkout.session.completed` and `payment_intent.succeeded`, so when
 * the payment row is missing the lines are parked in `pendingPaymentLineItems`
 * for `upsertPayment`'s insert branch. Replaces, so redeliveries are safe.
 */
export const recordPaymentLineItems = mutation({
  args: pendingPaymentLineItemFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { stripePaymentIntentId, lineItems } = args;
    const payment = await ctx.db
      .query("payments")
      .withIndex("by_stripe_payment_intent_id", (q) =>
        q.eq("stripePaymentIntentId", stripePaymentIntentId),
      )
      .first();
    if (payment) {
      await ctx.db.patch("payments", payment._id, { lineItems });
      return null;
    }
    const pending = await ctx.db
      .query("pendingPaymentLineItems")
      .withIndex("by_stripe_payment_intent_id", (q) =>
        q.eq("stripePaymentIntentId", stripePaymentIntentId),
      )
      .first();
    if (pending) {
      await ctx.db.patch("pendingPaymentLineItems", pending._id, { lineItems });
    } else {
      await ctx.db.insert("pendingPaymentLineItems", args);
    }
    return null;
  },
});

// DISPUTE MUTATIONS

export const upsertDispute = mutation({
  args: disputeFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("disputes")
      .withIndex("by_stripe_dispute_id", (q) =>
        q.eq("stripeDisputeId", args.stripeDisputeId),
      )
      .first();

    const accountId =
      args.accountId ?? (await paymentSeller(ctx, args.stripePaymentIntentId));
    const record = { ...args, ...(accountId ? { accountId } : {}) };
    if (existing) {
      await ctx.db.patch("disputes", existing._id, record);
    } else {
      await ctx.db.insert("disputes", record);
    }

    return null;
  },
});

// TRANSFER MUTATIONS (ledger — BTS-12)

export const upsertTransfer = mutation({
  args: transferFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("transfers")
      .withIndex("by_stripe_transfer_id", (q) =>
        q.eq("stripeTransferId", args.stripeTransferId),
      )
      .first();

    if (existing) {
      // Reversal state is monotonic: a re-delivered/stale base payload must not
      // shrink reversedAmount or flip a fully-reversed row back to paid.
      const reversedAmount = Math.max(
        existing.reversedAmount ?? 0,
        args.reversedAmount ?? 0,
      );
      const derived = deriveReversalState(
        args.amount,
        reversedAmount,
        args.status,
      );
      await syncCommissionTransfer(ctx, { ...existing, ...args, ...derived });
      await ctx.db.patch("transfers", existing._id, { ...args, ...derived });
      await observeTransfer(
        ctx,
        (await ctx.db.get("transfers", existing._id))!,
      );
    } else {
      const derived = deriveReversalState(
        args.amount,
        args.reversedAmount ?? 0,
        args.status,
      );
      const transferId = await ctx.db.insert("transfers", {
        ...args,
        ...derived,
      });
      await observeTransfer(ctx, (await ctx.db.get("transfers", transferId))!);
    }

    return null;
  },
});

/**
 * Record a (possibly partial) reversal against a transfer, denormalizing the
 * cumulative `reversedAmount` and a derived `reversalStatus`. `reversedAmount`
 * is the new cumulative total (matches Stripe's `Transfer.amount_reversed`).
 */
export const recordTransferReversal = mutation(
  recordTransferReversalDefinition,
);

export const claimReversalSlices = mutation(claimReversalSlicesDefinition);

/**
 * Release a permanently-dead reversal claim (BTS-74): rewind each of the
 * operation's legs' claim frontier back to the pre-claim amount and delete the
 * op record, so the released capacity is claimable again and successors unwedge.
 *
 * Money-safety is enforced atomically here, against caller-supplied LIVE Stripe
 * `amount_reversed` per leg (the client reads Stripe; the mutation is the
 * transaction that gates the rewind):
 *
 *  - **Frontier check** — a leg's `reversalClaimedAmount` must equal this op's
 *    slice `to`. If a successor claimed BEYOND it, releasing would strand that
 *    successor (its slice depends on this hole being filled); we refuse so the
 *    caller re-executes instead.
 *  - **Money-never-moved check** — the leg's live `amount_reversed` must be
 *    `≤ slice.from`. If it already reached (or passed) `to`, the money moved and
 *    a release would permanently understate the ledger — refuse (re-execution,
 *    which records the moved money, is the remedy). A partial in `(from, to)` is
 *    likewise refused as ambiguous.
 *
 * The caller is responsible for the ≥24h idempotency-window age gate before
 * calling this — a release inside that window risks a cached retry re-moving
 * money after the rewind.
 */
export const releaseReversalClaim = mutation({
  args: {
    operationId: v.string(),
    verified: v.array(
      v.object({
        stripeTransferId: v.string(),
        amountReversed: v.number(),
      }),
    ),
  },
  returns: v.object({
    released: v.boolean(),
    rewound: v.array(
      v.object({ stripeTransferId: v.string(), to: v.number() }),
    ),
  }),
  handler: async (ctx, args) => {
    const op = await ctx.db
      .query("transferReversalOps")
      .withIndex("by_operation_id", (q) =>
        q.eq("operationId", args.operationId),
      )
      .first();
    if (!op) {
      throw new Error(
        `releaseReversalClaim: no reversal op ${args.operationId} to release`,
      );
    }

    const verifiedById = new Map(
      args.verified.map((r) => [r.stripeTransferId, r.amountReversed]),
    );

    // Pre-validate every slice BEFORE mutating anything (all-or-nothing).
    const plan: {
      legId: Id<"transfers">;
      stripeTransferId: string;
      from: number;
    }[] = [];
    for (const s of op.slices) {
      if (s.to <= s.from) continue; // empty slice — nothing claimed on this leg
      const leg = await ctx.db
        .query("transfers")
        .withIndex("by_stripe_transfer_id", (q) =>
          q.eq("stripeTransferId", s.stripeTransferId),
        )
        .first();
      if (!leg) {
        throw new Error(
          `releaseReversalClaim: leg ${s.stripeTransferId} not found`,
        );
      }
      if ((leg.reversalClaimedAmount ?? 0) !== s.to) {
        throw new Error(
          `releaseReversalClaim: leg ${s.stripeTransferId} claim frontier ` +
            `(${leg.reversalClaimedAmount ?? 0}) moved past this op's slice ` +
            `(to=${s.to}); a successor depends on it — re-execute instead`,
        );
      }
      const live = verifiedById.get(s.stripeTransferId);
      if (live === undefined) {
        throw new Error(
          `releaseReversalClaim: missing live amount_reversed for ${s.stripeTransferId}`,
        );
      }
      if (live > s.from) {
        throw new Error(
          `releaseReversalClaim: money already moved on ${s.stripeTransferId} ` +
            `(amount_reversed=${live} > from=${s.from}); re-execute to record it`,
        );
      }
      plan.push({
        legId: leg._id,
        stripeTransferId: s.stripeTransferId,
        from: s.from,
      });
    }

    // Rewind each leg's claim frontier to the pre-claim amount, then drop the op.
    const rewound: { stripeTransferId: string; to: number }[] = [];
    for (const p of plan) {
      await ctx.db.patch("transfers", p.legId, {
        reversalClaimedAmount: p.from,
      });
      if (plan.length <= synchronousTransferFactLimit)
        await observeTransfer(ctx, (await ctx.db.get("transfers", p.legId))!);
      rewound.push({ stripeTransferId: p.stripeTransferId, to: p.from });
    }
    if (plan.length > synchronousTransferFactLimit)
      await deferTransferFacts(
        ctx,
        op,
        plan.map((p) => p.legId),
      );
    await captureReversal(ctx, op, true);
    await ctx.db.delete("transferReversalOps", op._id);

    return { released: true, rewound };
  },
});
