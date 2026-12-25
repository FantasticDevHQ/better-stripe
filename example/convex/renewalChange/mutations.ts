import { v } from "convex/values";
import { components } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "../_generated/server";
import { observation, outcome, reviewedTerms } from "./schema";
import {
  APPROVAL_MS,
  AUTHORIZATION_SCOPE,
  COMPONENT_SCOPE,
  approved,
  mayStartAgain,
  ownChange,
} from "./policy";

const change = { changeId: v.id("renewalChanges") };
const refs = components.betterStripe.renewalOperations;
/** Generous time after the renewal in which the customer can still check it. */
const OBSERVE_AFTER_RENEWAL_MS = 35 * 24 * 60 * 60_000;

/**
 * Trusted setup, reachable only with deployment admin access. It links one
 * signed-in identity to the example customer and offers one price change.
 */
export const offer = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    subscriptionId: v.string(),
    targetPriceId: v.string(),
    targetProductId: v.string(),
  },
  returns: v.id("renewalChanges"),
  handler: async (ctx, args) => {
    const linked = await ctx.db
      .query("users")
      .withIndex("by_auth_token", (q) =>
        q.eq("authTokenIdentifier", args.tokenIdentifier),
      )
      .unique();
    let userId = linked?._id;
    if (!userId) {
      // Reuse the seeded customer, unless another sign-in already owns it.
      const customer = await ctx.db
        .query("users")
        .withIndex("by_role", (q) => q.eq("role", "customer"))
        .first();
      const authTokenIdentifier = args.tokenIdentifier;
      if (customer && !customer.authTokenIdentifier) {
        userId = customer._id;
        await ctx.db.patch("users", userId, { authTokenIdentifier });
      } else
        userId = await ctx.db.insert("users", {
          name: "Renewal example customer",
          email: "renewal-customer@example.com",
          role: "customer",
          authTokenIdentifier,
        });
    }
    const existing = await ctx.db
      .query("renewalChanges")
      .withIndex("by_user_and_subscription", (q) =>
        q.eq("userId", userId).eq("subscriptionId", args.subscriptionId),
      )
      .unique();
    if (existing)
      throw new Error("This subscription already has a renewal change");
    return ctx.db.insert("renewalChanges", {
      userId,
      ...args,
      terms: null,
      consent: null,
      schedulingStartedAt: null,
      refusal: null,
      attachment: null,
      configuration: null,
      observation: null,
    });
  },
});

/**
 * A random ID without digits. The SDK refuses text with 13 or more digits in a
 * row, even across hyphens, and about 1 in 50 UUIDs has that.
 */
const consentId = () =>
  crypto.randomUUID().replace(/\d/g, (digit) => "ghijklmnop"[Number(digit)]);

const cleared = {
  consent: null,
  schedulingStartedAt: null,
  refusal: null,
  attachment: null,
  configuration: null,
  observation: null,
};
/** Fresh terms replace an earlier review and its approval. */
export const storeReview = internalMutation({
  args: { ...change, terms: reviewedTerms },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    if (!mayStartAgain(row, Date.now()))
      throw new Error("This change was already sent to Stripe");
    await ctx.db.patch("renewalChanges", row._id, {
      ...cleared,
      terms: args.terms,
    });
    return null;
  },
});

/** Consent covers exactly the reviewed terms the customer is looking at. */
export const approve = mutation({
  args: { ...change, reviewedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    const now = Date.now();
    if (
      row.terms?.reviewedAt !== args.reviewedAt ||
      row.schedulingStartedAt !== null ||
      row.terms.expected.periodEnd * 1000 <= now
    )
      throw new Error("Review the current terms before approving");
    await ctx.db.patch("renewalChanges", row._id, {
      consent: {
        id: consentId(),
        revision: 1,
        expiresAtMs: now + APPROVAL_MS,
        observeUntilMs:
          row.terms.expected.periodEnd * 1000 + OBSERVE_AFTER_RENEWAL_MS,
        withdrawn: false,
      },
      refusal: null,
    });
    return null;
  },
});

/** Stops steps that have not started. It does not undo anything in Stripe. */
export const withdraw = mutation({
  args: change,
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    if (row.consent)
      await ctx.db.patch("renewalChanges", row._id, {
        consent: { ...row.consent, withdrawn: true },
      });
    return null;
  },
});

/** One approval starts scheduling once, whatever the browser repeats. */
export const beginScheduling = internalMutation({
  args: change,
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    const now = Date.now();
    if (
      !row.terms ||
      !row.consent ||
      !approved(row, now) ||
      row.schedulingStartedAt !== null
    )
      throw new Error("Approve the current terms before scheduling");
    await ctx.db.patch("renewalChanges", row._id, { schedulingStartedAt: now });
    return {
      expected: row.terms.expected,
      authorization: {
        scope: AUTHORIZATION_SCOPE,
        id: row.consent.id,
        revision: row.consent.revision,
      },
    };
  },
});

const prepared = {
  requestBinding: v.string(),
  createArgs: v.object({
    authorizationScope: v.string(),
    authorizationRevision: v.number(),
    logicalOperationId: v.string(),
    recordJSON: v.string(),
  }),
};
const stageName = v.union(v.literal("attachment"), v.literal("configuration"));
/**
 * The component operation and the host's reference to it commit together, before
 * the SDK may contact Stripe. A crash can never leave an unnamed operation.
 */
export const storeOperation = internalMutation({
  args: { ...change, stage: stageName, ...prepared },
  returns: v.string(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    if (row.schedulingStartedAt === null || row[args.stage])
      throw new Error("This step already has an operation");
    const created = await ctx.runMutation(
      refs.mutations.createAuthorizedOperation,
      args.createArgs,
    );
    if (created.status === "conflict")
      throw new Error("The operation identity was already used");
    const operation = {
      operationId: created.operationId,
      logicalOperationId: args.createArgs.logicalOperationId,
      requestBinding: args.requestBinding,
      outcome: null,
    };
    await ctx.db.patch(
      "renewalChanges",
      row._id,
      args.stage === "attachment"
        ? { attachment: operation }
        : { configuration: operation },
    );
    return created.operationId;
  },
});

export const recordOutcome = internalMutation({
  args: { ...change, stage: stageName, outcome },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    const operation = row[args.stage];
    if (!operation) throw new Error("This step has no operation");
    const next = { ...operation, outcome: args.outcome };
    await ctx.db.patch(
      "renewalChanges",
      row._id,
      args.stage === "attachment"
        ? { attachment: next }
        : { configuration: next },
    );
    return null;
  },
});
export const recordRefusal = internalMutation({
  args: { ...change, reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    await ctx.db.patch("renewalChanges", row._id, { refusal: args.reason });
    return null;
  },
});

async function acknowledgedSchedule(ctx: MutationCtx, operationId: string) {
  const receipt = await ctx.runQuery(refs.queries.readProviderAcknowledgement, {
    operationId,
  });
  if (!receipt) return null;
  const { scheduleId } = JSON.parse(receipt.receiptJSON) as {
    scheduleId: string;
  };
  return scheduleId;
}
type Grant = Omit<Doc<"renewalOperationGrants">, "_id" | "_creationTime">;
/**
 * Read permission for the customer's own change. The schedule comes from the
 * retained receipt, never from the browser or from a schedule found in Stripe.
 */
export const grantObservation = internalMutation({
  args: { ...change, currentInvoiceId: v.union(v.string(), v.null()) },
  returns: v.union(
    v.object({
      attachmentOperationId: v.string(),
      configurationOperationId: v.union(v.string(), v.null()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    const { terms, consent, attachment, configuration } = row;
    if (!terms || !consent || !attachment) return null;
    const operations = {
      componentScope: COMPONENT_SCOPE,
      parentOperationId: attachment.operationId,
      operationId: configuration?.operationId ?? null,
    };
    const permission = {
      authorizationId: consent.id,
      authorizationRevision: consent.revision,
      expiresAtMs: consent.observeUntilMs,
      revoked: false,
    };
    const grant: Grant = {
      userId: row.userId,
      tokenIdentifier: row.tokenIdentifier,
      ...operations,
      providerScope: {
        mode: "platform",
        stripeAccount: null,
        livemode: terms.expected.livemode,
        customerAccountId: terms.expected.customerAccountId,
        customerId: terms.customerId,
        subscriptionId: terms.expected.subscriptionId,
        scheduleId: await acknowledgedSchedule(ctx, attachment.operationId),
      },
      observation: permission,
      invoice:
        terms.originalInvoiceId &&
        args.currentInvoiceId &&
        terms.originalInvoiceId !== args.currentInvoiceId
          ? {
              ...permission,
              originalInvoiceId: terms.originalInvoiceId,
              currentInvoiceId: args.currentInvoiceId,
            }
          : null,
    };
    const existing = await ctx.db
      .query("renewalOperationGrants")
      .withIndex("by_user_and_operation", (q) =>
        q
          .eq("userId", row.userId)
          .eq("componentScope", operations.componentScope)
          .eq("parentOperationId", operations.parentOperationId)
          .eq("operationId", operations.operationId),
      )
      .unique();
    if (existing)
      await ctx.db.replace("renewalOperationGrants", existing._id, grant);
    else await ctx.db.insert("renewalOperationGrants", grant);
    return {
      attachmentOperationId: attachment.operationId,
      configurationOperationId: operations.operationId,
    };
  },
});
export const recordObservation = internalMutation({
  args: { ...change, observation },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ownChange(ctx, args.changeId);
    await ctx.db.patch("renewalChanges", row._id, {
      observation: args.observation,
    });
    return null;
  },
});
