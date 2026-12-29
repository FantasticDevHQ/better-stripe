import { convexTest } from "convex-test";
import {
  componentsGeneric,
  defineSchema,
  defineTable,
  httpRouter,
  internalMutationGeneric,
  makeFunctionReference,
} from "convex/server";
import { v } from "convex/values";
import Stripe from "stripe";
import { vi } from "vitest";

import schema from "../../component/schema.js";
import type { Component } from "../helpers.js";
import { BetterStripe, registerRoutes } from "../index.js";
import type {
  RegisterRoutesConfig,
  StripeComponentCheckoutSession,
  StripeComponentInvoice,
  StripeComponentPayment,
  StripeComponentPrice,
  StripeComponentProduct,
  StripeComponentSubscription,
  SyncTriggerCtx,
  WebhookHandlerRefs,
} from "../types.js";

export const component = componentsGeneric()
  .betterStripe as unknown as Component;
export const ROUTE_TEST_KEY = "sk_test_webhook_route";
const modules = import.meta.glob("../../component/**/*.*s");
const secret = "whsec_synthetic_webhook_route";
const recordRef = makeFunctionReference<"mutation", { call: string }, null>(
  "routeHost:record",
);

/**
 * A host app with the component mounted, driven through its real HTTP route by
 * signed events. Every sync trigger and the checkout hook append to `calls()`.
 * Use fake `setTimeout` timers so scheduled hooks can be flushed.
 */
export function webhookRouteFixture(
  config: RegisterRoutesConfig = {},
  { isRegistered = true } = {},
) {
  const record = (name: string) => async (ctx: SyncTriggerCtx, doc: object) => {
    const state = doc as { status?: string; active?: boolean };
    await ctx.runMutation(recordRef, {
      call: `${name}:${state.status ?? state.active}`,
    });
  };
  const both = (name: string) => ({
    onCreate: record(`${name}.create`),
    onUpdate: record(`${name}.update`),
  });
  const sdk = new BetterStripe(component, {
    STRIPE_SECRET_KEY: ROUTE_TEST_KEY,
    triggers: {
      checkoutSession: { onCompleted: record("checkout.completed") },
      payment: { onCreate: record("payment.create") },
      invoice: both("invoice"),
      subscription: both("subscription"),
      product: both("product"),
      price: both("price"),
    },
    hooks: {
      onCheckoutCompleted: async (ctx, doc) => {
        await ctx.runMutation(recordRef, { call: `hook:${doc.status}` });
      },
    },
  });
  const http = httpRouter();
  registerRoutes(http, component, {
    stripeSecretKey: ROUTE_TEST_KEY,
    webhookSecret: secret,
    ...(isRegistered
      ? {
          webhooks: {
            syncWebhook: makeFunctionReference("routeHost:syncWebhook"),
            asyncWebhook: makeFunctionReference("routeHost:asyncWebhook"),
          } as unknown as WebhookHandlerRefs,
        }
      : {}),
    ...config,
  });
  const t = convexTest(
    defineSchema({ calls: defineTable({ call: v.string() }) }),
    {
      "./_generated/server.ts": () =>
        import("../../component/_generated/server.js"),
      "./http.ts": async () => ({ default: http }),
      "./routeHost.ts": async () => ({
        ...sdk.webhookHandlers(),
        record: internalMutationGeneric({
          args: { call: v.string() },
          returns: v.null(),
          handler: async (ctx, args) => {
            await ctx.db.insert("calls", args);
            return null;
          },
        }),
      }),
    },
  );
  t.registerComponent(
    "betterStripe",
    schema,
    Object.fromEntries(
      Object.entries(modules).map(([path, loader]) => [
        path.split("/component/")[1]!,
        loader,
      ]),
    ),
  );
  const { billing, connect, products, webhooks } = component;
  return {
    t,
    send: async (
      id: string,
      type: string,
      object: Record<string, unknown>,
      { account, created = 100 }: { account?: string; created?: number } = {},
    ) => {
      const body = JSON.stringify({
        id,
        object: "event",
        type,
        livemode: false,
        created,
        ...(account ? { account } : {}),
        data: { object },
      });
      const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
        payload: body,
        secret,
      });
      const response = await t.fetch("/stripe/webhook", {
        method: "POST",
        body,
        headers: { "stripe-signature": signature },
      });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return response.status;
    },
    calls: async () =>
      (await t.run((ctx) => ctx.db.query("calls").collect())).map(
        (row) => row.call,
      ),
    ledger: async (stripeEventId: string) =>
      (
        (await t.query(webhooks.queries.getWebhookEvent, {
          stripeEventId,
        })) as { status: string } | null
      )?.status,
    checkout: (stripeSessionId: string) =>
      t.query(billing.queries.getCheckoutSessionByStripeId, {
        stripeSessionId,
      }) as Promise<StripeComponentCheckoutSession | null>,
    subscription: (stripeSubscriptionId: string) =>
      t.query(billing.queries.getSubscriptionByStripeId, {
        stripeSubscriptionId,
      }) as Promise<StripeComponentSubscription | null>,
    invoice: (stripeInvoiceId: string) =>
      t.query(billing.queries.getInvoiceByStripeId, {
        stripeInvoiceId,
      }) as Promise<StripeComponentInvoice | null>,
    payment: (stripePaymentIntentId: string) =>
      t.query(connect.queries.getPaymentByStripeId, {
        stripePaymentIntentId,
      }) as Promise<StripeComponentPayment | null>,
    product: (stripeProductId: string) =>
      t.query(products.queries.getProductByStripeId, {
        stripeProductId,
      }) as Promise<StripeComponentProduct | null>,
    price: (stripePriceId: string) =>
      t.query(products.queries.getPriceByStripeId, {
        stripePriceId,
      }) as Promise<StripeComponentPrice | null>,
  };
}
