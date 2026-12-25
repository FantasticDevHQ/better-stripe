import { v } from "convex/values";
import { internalQuery, query, type QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { historyActor } from "../billing/history/actor";
import { expectedSelectors, observation, outcome, priceTerms } from "./schema";
import {
  AUTHORIZATION_SCOPE,
  approved,
  ownChange,
  sameSelectors,
} from "./policy";

const progress = v.union(
  v.object({ outcome: v.union(outcome, v.null()) }),
  v.null(),
);
/** Display data only. Bindings, keys and provider material stay on the server. */
export const list = query({
  args: {},
  returns: v.array(
    v.object({
      changeId: v.id("renewalChanges"),
      subscriptionId: v.string(),
      terms: v.union(
        v.object({
          reviewedAt: v.number(),
          periodEnd: v.number(),
          quantity: v.number(),
          current: priceTerms,
          target: priceTerms,
        }),
        v.null(),
      ),
      approval: v.union(
        v.object({ withdrawn: v.boolean(), expiresAtMs: v.number() }),
        v.null(),
      ),
      schedulingStartedAt: v.union(v.number(), v.null()),
      refusal: v.union(v.string(), v.null()),
      attachment: progress,
      configuration: progress,
      observation: v.union(observation, v.null()),
    }),
  ),
  handler: async (ctx) => {
    const user = await historyActor(ctx);
    const changes = await ctx.db
      .query("renewalChanges")
      .withIndex("by_user_and_subscription", (q) => q.eq("userId", user._id))
      .take(20);
    return changes
      .filter((change) => change.tokenIdentifier === user.authTokenIdentifier)
      .map(({ terms, consent, ...change }) => ({
        changeId: change._id,
        subscriptionId: change.subscriptionId,
        terms: terms && {
          reviewedAt: terms.reviewedAt,
          periodEnd: terms.expected.periodEnd,
          quantity: terms.quantity,
          current: terms.current,
          target: terms.target,
        },
        approval: consent && {
          withdrawn: consent.withdrawn,
          expiresAtMs: consent.expiresAtMs,
        },
        schedulingStartedAt: change.schedulingStartedAt,
        refusal: change.refusal,
        attachment: change.attachment && { outcome: change.attachment.outcome },
        configuration: change.configuration && {
          outcome: change.configuration.outcome,
        },
        observation: change.observation,
      }));
  },
});

export const own = internalQuery({
  args: { changeId: v.id("renewalChanges") },
  handler: async (ctx, args) => ownChange(ctx, args.changeId),
});

const authorizationFields = {
  operationId: v.string(),
  authorizationScope: v.string(),
  authorizationId: v.string(),
  authorizationRevision: v.number(),
  logicalOperationId: v.string(),
  requestBinding: v.string(),
  expected: expectedSelectors,
};
type Request = {
  operationId: string;
  authorizationScope: string;
  authorizationId: string;
  authorizationRevision: number;
  logicalOperationId: string;
  requestBinding: string;
  expected: Parameters<typeof sameSelectors>[0];
};
/** The signed-in customer's live approval of these exact terms, or nothing. */
async function approvedChange(
  ctx: QueryCtx,
  args: Request,
  stage: "attachment" | "configuration",
): Promise<Doc<"renewalChanges"> | null> {
  const user = await historyActor(ctx);
  if (args.authorizationScope !== AUTHORIZATION_SCOPE) return null;
  const changes = await ctx.db
    .query("renewalChanges")
    .withIndex("by_user_and_subscription", (q) =>
      q
        .eq("userId", user._id)
        .eq("subscriptionId", args.expected.subscriptionId),
    )
    .take(2);
  const change = changes[0];
  const operation = change?.[stage];
  return changes.length === 1 &&
    change.tokenIdentifier === user.authTokenIdentifier &&
    approved(change, Date.now()) &&
    change.consent?.id === args.authorizationId &&
    change.consent.revision === args.authorizationRevision &&
    change.terms !== null &&
    sameSelectors(change.terms.expected, args.expected) &&
    operation?.operationId === args.operationId &&
    operation.logicalOperationId === args.logicalOperationId &&
    operation.requestBinding === args.requestBinding
    ? change
    : null;
}
export const authorizeAttachment = internalQuery({
  args: {
    capability: v.literal("renewal_attachment_v1"),
    ...authorizationFields,
  },
  returns: v.boolean(),
  handler: async (ctx, args) =>
    (await approvedChange(ctx, args, "attachment")) !== null,
});
export const authorizeConfiguration = internalQuery({
  args: {
    capability: v.literal("renewal_configuration_v1"),
    attachmentOperationId: v.string(),
    ...authorizationFields,
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const change = await approvedChange(ctx, args, "configuration");
    return change?.attachment?.operationId === args.attachmentOperationId;
  },
});
