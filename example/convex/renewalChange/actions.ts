"use node";

import {
  BetterStripe,
  prepareRenewalAttachmentOperation,
  prepareRenewalConfigurationOperation,
  type AttachRenewalScheduleResult,
  type ConfigureRenewalScheduleResult,
} from "@fantastic.dev/better-stripe/node";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, env, type ActionCtx } from "../_generated/server";
import { COMPONENT_SCOPE } from "./policy";

const { mutations, queries } = internal.renewalChange;
const journal = components.betterStripe.renewalOperations.queries;
const change = { changeId: v.id("renewalChanges") };
// The import above must come from `/node`: that entry point registers the
// attach, configure and observe engines for this runtime.
const sdk = () =>
  new BetterStripe(components.betterStripe, {
    STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
  });
const seconds = () => Math.floor(Date.now() / 1000);
const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : (value?.id ?? null);

/** Reads the exact original and target from Stripe. Nothing is written there. */
export const review = action({
  args: change,
  returns: v.null(),
  handler: async (ctx, args) => {
    const offer = await ctx.runQuery(queries.own, args);
    const client = sdk();
    const subscription = await client.getSubscriptionFromStripe(ctx, {
      stripeSubscriptionId: offer.subscriptionId,
    });
    const item = subscription.items.data[0];
    const customerAccountId = subscription.customer_account;
    const currentProductId = idOf(item?.price.product);
    if (!item || !customerAccountId || !currentProductId)
      throw new Error("This subscription cannot be changed here");
    const expected = {
      customerAccountId,
      subscriptionId: subscription.id,
      itemId: item.id,
      currentPriceId: item.price.id,
      currentProductId,
      targetPriceId: offer.targetPriceId,
      targetProductId: offer.targetProductId,
      periodStart: item.current_period_start,
      periodEnd: item.current_period_end,
      livemode: subscription.livemode,
    };
    const context = await client.readRenewalPriceReplacementContext(ctx, {
      expected,
    });
    const terms = (price: Record<string, unknown>) => {
      const recurring = price.recurring as {
        interval: string;
        interval_count: number;
      };
      return {
        priceId: String(price.id),
        label: String(price.nickname ?? price.id),
        unitAmount:
          typeof price.unit_amount === "number" ? price.unit_amount : null,
        currency: String(price.currency),
        interval: recurring.interval,
        intervalCount: recurring.interval_count,
      };
    };
    await ctx.runMutation(mutations.storeReview, {
      ...args,
      terms: {
        reviewedAt: Date.now(),
        expected,
        customerId: context.billingCustomer.id,
        originalInvoiceId: idOf(subscription.latest_invoice),
        quantity: item.quantity ?? 1,
        current: terms({ ...item.price }),
        target: terms(context.targetPrice),
      },
    });
    return null;
  },
});

const outcomeOf = (
  result: AttachRenewalScheduleResult | ConfigureRenewalScheduleResult,
) => ({
  status: result.status,
  reason: "reason" in result ? result.reason : null,
});

async function attach(
  ctx: ActionCtx,
  client: BetterStripe,
  changeId: Id<"renewalChanges">,
) {
  const { expected, authorization } = await ctx.runMutation(
    mutations.beginScheduling,
    { changeId },
  );
  let prepared;
  let operationId;
  try {
    const context = await client.readRenewalPriceReplacementContext(ctx, {
      expected,
    });
    prepared = await prepareRenewalAttachmentOperation({
      preparation: {
        subscription: context.subscription,
        targetPrice: context.targetPrice,
        billingCustomer: context.billingCustomer,
        expected,
        key: authorization.id,
      },
      authorization,
      logicalOperationId: `${authorization.id}:attach`,
      attachKey: `renewal:${authorization.id}:attach`,
      firstDispatchedAt: seconds(),
    });
    operationId = await ctx.runMutation(mutations.storeOperation, {
      changeId,
      stage: "attachment",
      ...prepared,
    });
  } catch {
    // The terms changed or are outside the supported profile. Nothing was sent.
    await ctx.runMutation(mutations.recordRefusal, {
      changeId,
      reason: "terms_changed_or_unsupported",
    });
    return null;
  }
  const result = await client.attachRenewalSchedule(ctx, {
    operationId,
    requestBinding: prepared.requestBinding,
    authorizationQuery: queries.authorizeAttachment,
  });
  await ctx.runMutation(mutations.recordOutcome, {
    changeId,
    stage: "attachment",
    outcome: outcomeOf(result),
  });
  return result.status === "attached_incomplete"
    ? { operationId, authorization }
    : null;
}

async function configure(
  ctx: ActionCtx,
  client: BetterStripe,
  changeId: Id<"renewalChanges">,
  attached: NonNullable<Awaited<ReturnType<typeof attach>>>,
) {
  const { operationId: parentId, authorization } = attached;
  const parent = await ctx.runQuery(journal.loadAuthorizedOperation, {
    operationId: parentId,
  });
  const receipt = await ctx.runQuery(journal.readProviderAcknowledgement, {
    operationId: parentId,
  });
  let prepared;
  let operationId;
  try {
    if (!parent?.activeAttempt || !receipt)
      throw new Error("Attachment receipt required");
    prepared = await prepareRenewalConfigurationOperation({
      attachment: {
        operationId: parentId,
        recordJSON: parent.recordJSON,
        attemptId: parent.activeAttempt.attemptId,
        sourcePayloadId: parent.activeAttempt.payloadId,
        receiptJSON: receipt.receiptJSON,
      },
      authorization,
      logicalOperationId: `${authorization.id}:configure`,
      configureKey: `renewal:${authorization.id}:configure`,
      firstDispatchedAt: seconds(),
    });
    operationId = await ctx.runMutation(mutations.storeOperation, {
      changeId,
      stage: "configuration",
      ...prepared,
    });
  } catch {
    await ctx.runMutation(mutations.recordRefusal, {
      changeId,
      reason: "configuration_unsupported",
    });
    return;
  }
  const result = await client.configureRenewalSchedule(ctx, {
    operationId,
    requestBinding: prepared.requestBinding,
    authorizationQuery: queries.authorizeConfiguration,
  });
  await ctx.runMutation(mutations.recordOutcome, {
    changeId,
    stage: "configuration",
    outcome: outcomeOf(result),
  });
}

/**
 * Attach, then configure, in one action with one SDK instance: configuration
 * needs the live attachment and its original 30-second window.
 */
export const schedule = action({
  args: change,
  returns: v.null(),
  handler: async (ctx, { changeId }) => {
    const client = sdk();
    const attached = await attach(ctx, client, changeId);
    if (attached) await configure(ctx, client, changeId, attached);
    return null;
  },
});

/** Asks Stripe what is true now. Safe to repeat; it only sends GET requests. */
export const check = action({
  args: change,
  returns: v.null(),
  handler: async (ctx, { changeId }) => {
    const { subscriptionId } = await ctx.runQuery(queries.own, { changeId });
    const client = sdk();
    // Only names the invoice this customer may read. Observation verifies it.
    const currentInvoiceId = await client
      .getSubscriptionFromStripe(ctx, { stripeSubscriptionId: subscriptionId })
      .then((subscription) => idOf(subscription.latest_invoice))
      .catch(() => null);
    const operations = await ctx.runMutation(mutations.grantObservation, {
      changeId,
      currentInvoiceId,
    });
    if (!operations) throw new Error("Nothing was scheduled yet");
    const result = await client.observeRenewalPriceReplacement(ctx, {
      attachmentOperationId: operations.attachmentOperationId,
      ...(operations.configurationOperationId
        ? { configurationOperationId: operations.configurationOperationId }
        : {}),
      componentScope: COMPONENT_SCOPE,
      observationQuery: internal.renewalAuthorization.queries.observe,
      invoiceQuery: internal.renewalAuthorization.queries.invoices,
    });
    await ctx.runMutation(mutations.recordObservation, {
      changeId,
      observation: {
        status: result.status,
        reason: "reason" in result ? result.reason : null,
        checkedAt: Date.now(),
      },
    });
    return null;
  },
});
