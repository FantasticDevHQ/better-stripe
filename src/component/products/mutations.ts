import { ConvexError, v } from "convex/values";

import { mutation } from "../_generated/server";
import { upsertResultValidator } from "../lib/upsertResult";
import {
  priceIntervalValidator,
  priceTypeValidator,
  productFields,
} from "./validators";

const deletionArgs = {
  deletedAt: v.optional(v.number()),
  /** Stripe event `created`. Omit when writing a live object read from Stripe. */
  eventCreated: v.optional(v.number()),
};

/** An event from before the deletion must not bring the row back. */
function isBeforeDeletion(deletedAt?: number, eventCreated?: number) {
  return (
    deletedAt !== undefined &&
    eventCreated !== undefined &&
    eventCreated <= deletedAt
  );
}

// =============================================================================
// PRODUCT MUTATIONS
// =============================================================================

export const upsertProduct = mutation({
  args: {
    stripeProductId: v.string(),
    accountId: v.optional(v.string()),
    name: v.string(),
    description: v.optional(v.string()),
    active: v.boolean(),
    ...deletionArgs,
    metadata: v.optional(v.any()),
  },
  returns: upsertResultValidator,
  handler: async (ctx, { eventCreated, ...args }) => {
    const existing = await ctx.db
      .query("products")
      .withIndex("by_stripe_product_id", (q) =>
        q.eq("stripeProductId", args.stripeProductId),
      )
      .first();

    if (existing) {
      if (isBeforeDeletion(existing.deletedAt, eventCreated))
        return "stale" as const;
      await ctx.db.patch("products", existing._id, {
        ...args,
        deletedAt: args.deletedAt,
      });
    } else {
      await ctx.db.insert("products", args);
    }

    return null;
  },
});

/** Atomically import provider fields without reassigning a claimed owner. */
export const adoptProduct = mutation({
  args: productFields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("products")
      .withIndex("by_stripe_product_id", (q) =>
        q.eq("stripeProductId", args.stripeProductId),
      )
      .first();
    if (
      existing?.accountId !== undefined &&
      args.accountId !== undefined &&
      existing.accountId !== args.accountId
    ) {
      throw new ConvexError({
        code: "INVALID_CONFIGURATION",
        message: "Product ownership cannot be reassigned by adoption",
      });
    }
    if (existing) {
      await ctx.db.patch("products", existing._id, {
        ...args,
        accountId: existing.accountId ?? args.accountId,
        deletedAt: args.deletedAt,
      });
    } else {
      await ctx.db.insert("products", args);
    }
    return null;
  },
});

// =============================================================================
// PRICE MUTATIONS
// =============================================================================

export const upsertPrice = mutation({
  args: {
    stripePriceId: v.string(),
    productId: v.string(),
    stripeProductId: v.string(),
    nickname: v.optional(v.string()),
    unitAmount: v.number(),
    currency: v.string(),
    active: v.boolean(),
    ...deletionArgs,
    type: priceTypeValidator,
    interval: priceIntervalValidator,
    intervalCount: v.optional(v.number()),
    metadata: v.optional(v.any()),
  },
  returns: upsertResultValidator,
  handler: async (ctx, { eventCreated, ...args }) => {
    const existing = await ctx.db
      .query("prices")
      .withIndex("by_stripe_price_id", (q) =>
        q.eq("stripePriceId", args.stripePriceId),
      )
      .first();

    if (existing) {
      if (isBeforeDeletion(existing.deletedAt, eventCreated))
        return "stale" as const;
      await ctx.db.patch("prices", existing._id, {
        ...args,
        deletedAt: args.deletedAt,
      });
    } else {
      await ctx.db.insert("prices", args);
    }

    return null;
  },
});
