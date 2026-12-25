import { defineTable } from "convex/server";
import { v } from "convex/values";

/** The exact original and target the customer approves. */
export const expectedSelectors = v.object({
  customerAccountId: v.string(),
  subscriptionId: v.string(),
  itemId: v.string(),
  currentPriceId: v.string(),
  currentProductId: v.string(),
  targetPriceId: v.string(),
  targetProductId: v.string(),
  periodStart: v.number(),
  periodEnd: v.number(),
  livemode: v.boolean(),
});
export const priceTerms = v.object({
  priceId: v.string(),
  label: v.string(),
  unitAmount: v.union(v.number(), v.null()),
  currency: v.string(),
  interval: v.string(),
  intervalCount: v.number(),
});
export const reviewedTerms = v.object({
  reviewedAt: v.number(),
  expected: expectedSelectors,
  customerId: v.string(),
  originalInvoiceId: v.union(v.string(), v.null()),
  quantity: v.number(),
  current: priceTerms,
  target: priceTerms,
});
export const outcome = v.object({
  status: v.union(
    v.literal("attached_incomplete"),
    v.literal("configure_acknowledged"),
    v.literal("not_dispatched"),
    v.literal("conflict"),
    v.literal("timeout"),
    v.literal("unknown"),
  ),
  reason: v.union(v.string(), v.null()),
});
/** One retained component operation. A null outcome means it never reported back. */
export const stage = v.object({
  operationId: v.string(),
  logicalOperationId: v.string(),
  requestBinding: v.string(),
  outcome: v.union(outcome, v.null()),
});
export const observation = v.object({
  status: v.union(
    v.literal("none"),
    v.literal("attached_incomplete"),
    v.literal("pending"),
    v.literal("effective"),
    v.literal("unknown"),
    v.literal("conflict"),
    v.literal("refused"),
  ),
  reason: v.union(v.string(), v.null()),
  checkedAt: v.number(),
});

export const renewalChangeTables = {
  /** Host policy: which customer may move which subscription to which price. */
  renewalChanges: defineTable({
    userId: v.id("users"),
    tokenIdentifier: v.string(),
    subscriptionId: v.string(),
    targetPriceId: v.string(),
    targetProductId: v.string(),
    terms: v.union(reviewedTerms, v.null()),
    consent: v.union(
      v.object({
        id: v.string(),
        revision: v.number(),
        expiresAtMs: v.number(),
        observeUntilMs: v.number(),
        withdrawn: v.boolean(),
      }),
      v.null(),
    ),
    schedulingStartedAt: v.union(v.number(), v.null()),
    /** Refused before any component operation existed. */
    refusal: v.union(v.string(), v.null()),
    attachment: v.union(stage, v.null()),
    configuration: v.union(stage, v.null()),
    observation: v.union(observation, v.null()),
  })
    .index("by_user", ["userId"])
    .index("by_user_and_subscription", ["userId", "subscriptionId"]),
};
