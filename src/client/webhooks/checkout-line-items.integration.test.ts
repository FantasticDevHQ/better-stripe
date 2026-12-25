// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { componentsGeneric, defineSchema, httpRouter } from "convex/server";
import Stripe from "stripe";
import { afterEach, expect, it, vi } from "vitest";

import schema from "../../component/schema.js";
import { getStripeClient, type Component } from "../helpers.js";
import { registerRoutes } from "../index.js";
import type { StripeComponentPayment } from "../types.js";

const component = componentsGeneric().betterStripe as unknown as Component;
const modules = import.meta.glob("../../component/**/*.*s");
const secret = "whsec_synthetic_line_items";
const key = "sk_test_line_items";
const PI = "pi_slots";
const native = [
  { id: "li_a", price: { id: "price_a" }, quantity: 1, amount_total: 1000 },
  { id: "li_b", price: { id: "price_b" }, quantity: 3, amount_total: 6000 },
  { id: "li_c", price: { id: "price_c" }, quantity: 2, amount_total: 500 },
];
const stored = [
  {
    stripeLineItemId: "li_a",
    stripePriceId: "price_a",
    quantity: 1,
    amountTotal: 1000,
  },
  {
    stripeLineItemId: "li_b",
    stripePriceId: "price_b",
    quantity: 3,
    amountTotal: 6000,
  },
  {
    stripeLineItemId: "li_c",
    stripePriceId: "price_c",
    quantity: 2,
    amountTotal: 500,
  },
];

function fixture() {
  const listLineItems = vi
    .spyOn(getStripeClient(key).checkout.sessions, "listLineItems")
    .mockResolvedValue({ data: native } as never);
  const http = httpRouter();
  registerRoutes(http, component, {
    stripeSecretKey: key,
    webhookSecret: secret,
  });
  const t = convexTest(defineSchema({}), {
    "./_generated/server.ts": () =>
      import("../../component/_generated/server.js"),
    "./http.ts": async () => ({ default: http }),
  });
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
  const send = async (
    id: string,
    type: string,
    object: Record<string, unknown>,
    account?: string,
  ) => {
    const body = JSON.stringify({
      id,
      object: "event",
      type,
      livemode: false,
      created: 100,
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
    return response.status;
  };
  return {
    listLineItems,
    checkout: (
      id: string,
      patch: Record<string, unknown> = {},
      account?: string,
    ) =>
      send(
        id,
        "checkout.session.completed",
        {
          id: "cs_slots",
          object: "checkout.session",
          mode: "payment",
          status: "complete",
          payment_intent: PI,
          metadata: { userId: "buyer" },
          ...patch,
        },
        account,
      ),
    paid: (id: string) =>
      send(id, "payment_intent.succeeded", {
        id: PI,
        object: "payment_intent",
        status: "succeeded",
        amount: 7500,
        currency: "usd",
        metadata: { userId: "buyer" },
      }),
    payment: () =>
      t.query(component.connect.queries.getPaymentByStripeId, {
        stripePaymentIntentId: PI,
      }) as Promise<StripeComponentPayment | null>,
    session: () =>
      t.query(component.billing.queries.getCheckoutSessionByStripeId, {
        stripeSessionId: "cs_slots",
      }) as Promise<{ status: string } | null>,
  };
}
afterEach(() => {
  vi.restoreAllMocks();
});

it("records three line items when the payment arrives first", async () => {
  const f = fixture();
  expect(await f.paid("evt_paid")).toBe(200);
  expect((await f.payment())?.lineItems).toBeUndefined();
  expect(await f.checkout("evt_checkout")).toBe(200);
  expect(await f.payment()).toMatchObject({
    amount: 7500,
    status: "succeeded",
    lineItems: stored,
  });
  expect(f.listLineItems).toHaveBeenCalledExactlyOnceWith("cs_slots", {
    limit: 100,
  });
});

it("records three line items when the checkout arrives first, and keeps them on redelivery", async () => {
  const f = fixture();
  expect(await f.checkout("evt_checkout")).toBe(200);
  expect(await f.checkout("evt_checkout_again")).toBe(200);
  expect(await f.payment()).toBeNull();
  expect(await f.paid("evt_paid")).toBe(200);
  expect((await f.payment())?.lineItems).toEqual(stored);
  expect(await f.paid("evt_paid_again")).toBe(200);
  expect((await f.payment())?.lineItems).toEqual(stored);
});

it("fails the event when Stripe cannot list lines, then records them on retry", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const f = fixture();
  await f.paid("evt_paid");
  f.listLineItems.mockRejectedValueOnce(new Error("No access"));
  expect(await f.checkout("evt_checkout")).toBeGreaterThanOrEqual(400);
  expect((await f.payment())?.lineItems).toBeUndefined();
  expect(await f.checkout("evt_checkout")).toBe(200);
  expect((await f.payment())?.lineItems).toEqual(stored);
});

it.each([
  ["subscription", { mode: "subscription", payment_intent: null }],
  ["fully discounted", { payment_intent: null }],
])("does not read line items for a %s checkout", async (_name, patch) => {
  const f = fixture();
  expect(await f.checkout("evt_checkout", patch)).toBe(200);
  expect(await f.session()).toMatchObject({ status: "complete" });
  expect(f.listLineItems).not.toHaveBeenCalled();
});

it("reads a connected account's checkout in that account", async () => {
  const f = fixture();
  expect(await f.checkout("evt_connected", {}, "acct_connected")).toBe(200);
  expect(f.listLineItems).toHaveBeenCalledExactlyOnceWith(
    "cs_slots",
    { limit: 100 },
    { stripeAccount: "acct_connected" },
  );
});
