import type Stripe from "stripe";
import { expect, it, vi } from "vitest";

import type { Component, RunCtx } from "../helpers.js";
import { BetterStripe } from "../index.js";
import type {
  CheckoutLineItem,
  CreateCheckoutSessionOptions,
} from "./checkoutOptions.js";

const TO_REF = Symbol.for("toReferencePath");
const MISMATCH = "Prepared Checkout correlation does not match.";
const slots: CheckoutLineItem[] = [
  { stripePriceId: "price_a", quantity: 1 },
  { stripePriceId: "price_b", quantity: 3 },
  { stripePriceId: "price_c" },
];
const rendered = [
  { price: "price_a", quantity: 1 },
  { price: "price_b", quantity: 3 },
  { price: "price_c", quantity: 1 },
];

function fixture() {
  const create = vi.fn().mockResolvedValue({ id: "cs_multi", status: "open" });
  const retrieve = vi.fn().mockResolvedValue({ id: "price" });
  const runMutation = vi.fn().mockResolvedValue(null);
  const runQuery = vi.fn().mockResolvedValue(null);
  const component = {
    billing: {
      mutations: {
        upsertCheckoutSession: {
          [TO_REF]: "betterStripe/billing/mutations/upsertCheckoutSession",
        },
      },
    },
  } as unknown as Component;
  const client = new BetterStripe(component as never, {
    STRIPE_SECRET_KEY: "sk_test_fake",
  });
  vi.spyOn(
    client as unknown as { stripe: () => Stripe },
    "stripe",
  ).mockReturnValue({
    checkout: { sessions: { create } },
    prices: { retrieve },
  } as unknown as Stripe);
  const ctx = { runMutation, runQuery } as unknown as RunCtx;
  return { client, ctx, create, retrieve, runMutation, runQuery };
}
const request = (
  patch: Partial<CreateCheckoutSessionOptions> = {},
): CreateCheckoutSessionOptions =>
  ({
    userId: "buyer",
    mode: "payment",
    returnUrl: "https://example.com/return",
    lineItems: slots,
    ...patch,
  }) as CreateCheckoutSessionOptions;

it("creates one payment session with every requested line item", async () => {
  const s = fixture();
  await s.client.createCheckoutSession(s.ctx, request());
  expect(s.create).toHaveBeenCalledOnce();
  expect(s.create.mock.calls[0][0].line_items).toEqual(rendered);
  expect(s.runMutation.mock.calls[0][1]).toMatchObject({
    stripeSessionId: "cs_multi",
    priceId: "price_a",
  });
});

const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ stripePriceId: `price_${i}` }));
it.each([1, 2, 20])("accepts %i payment line items", async (count) => {
  const s = fixture();
  await s.client.createCheckoutSession(
    s.ctx,
    request({ lineItems: lines(count) }),
  );
  expect(s.create.mock.calls[0][0].line_items).toHaveLength(count);
});

it.each([
  ["no lines", { lineItems: [] }, "1 to 20 lineItems"],
  ["21 lines", { lineItems: lines(21) }, "1 to 20 lineItems"],
  [
    "a zero quantity",
    { lineItems: [{ stripePriceId: "price_a", quantity: 0 }] },
    "positive integer quantity",
  ],
  [
    "a fractional quantity",
    { lineItems: [{ stripePriceId: "price_a", quantity: 1.5 }] },
    "positive integer quantity",
  ],
  [
    "a missing price",
    { lineItems: [{ stripePriceId: "" }] },
    "requires a stripePriceId",
  ],
  ["both forms", { stripePriceId: "price_a" }, "not both"],
  ["neither form", { lineItems: undefined }, "stripePriceId or lineItems"],
  [
    "two subscription lines",
    { mode: "subscription", lineItems: slots.slice(0, 2) },
    "only supported for payment-mode",
  ],
  [
    "two subscription lines through overrides",
    {
      mode: "subscription",
      lineItems: undefined,
      stripePriceId: "price_a",
      sessionOverrides: { line_items: rendered.slice(0, 2) },
    },
    "exactly one line item",
  ],
])("rejects %s before any write", async (_name, patch, message) => {
  const s = fixture();
  const opts = request(patch as Partial<CreateCheckoutSessionOptions>);
  await expect(s.client.createCheckoutSession(s.ctx, opts)).rejects.toThrow(
    message,
  );
  await expect(s.client.checkoutRequests.prepare(s.ctx, opts)).rejects.toThrow(
    message,
  );
  expect(s.create).not.toHaveBeenCalled();
  expect(s.runMutation).not.toHaveBeenCalled();
});

it("keeps the single-price subscription request unchanged", async () => {
  const s = fixture();
  await s.client.createCheckoutSession(
    s.ctx,
    request({
      mode: "subscription",
      lineItems: undefined,
      stripePriceId: "price_plan",
      quantity: 2,
    } as Partial<CreateCheckoutSessionOptions>),
  );
  expect(s.create.mock.calls[0][0].line_items).toEqual([
    { price: "price_plan", quantity: 2 },
  ]);
});

it("executes a persisted three-line snapshot unchanged", async () => {
  const s = fixture();
  const prepared = JSON.parse(
    JSON.stringify(await s.client.checkoutRequests.prepare(s.ctx, request())),
  );
  await s.client.checkoutRequests.execute(s.ctx, {
    prepared,
    idempotencyKey: "slots",
  });
  expect(prepared.request.line_items).toEqual(rendered);
  expect(s.create).toHaveBeenCalledWith(prepared.request, {
    idempotencyKey: "slots",
  });
});

it.each([
  ["price", (l: typeof rendered) => (l[1].price = "price_cheap")],
  ["quantity", (l: typeof rendered) => (l[2].quantity = 9)],
  ["order", (l: typeof rendered) => l.reverse()],
  ["missing line", (l: typeof rendered) => l.pop()],
  ["extra line", (l: typeof rendered) => l.push({ ...l[0] })],
])("rejects a prepared request with a changed %s", async (_name, change) => {
  const s = fixture();
  const prepared = await s.client.checkoutRequests.prepare(s.ctx, request());
  change(prepared.request.line_items as typeof rendered);
  await expect(
    s.client.checkoutRequests.execute(s.ctx, {
      prepared,
      idempotencyKey: "slots",
    }),
  ).rejects.toThrow(MISMATCH);
  const line_items = structuredClone(rendered);
  change(line_items);
  await expect(
    s.client.checkoutRequests.prepare(
      s.ctx,
      request({ sessionOverrides: { line_items } }),
    ),
  ).rejects.toThrow(MISMATCH);
  expect(s.create).not.toHaveBeenCalled();
});

it("checks platform ownership of every distinct destination-charge price", async () => {
  const s = fixture();
  s.runQuery.mockImplementation(async (ref: Record<symbol, string>) => {
    if (ref[TO_REF].endsWith("getPriceByStripeId"))
      return { stripeProductId: "prod" };
    if (ref[TO_REF].endsWith("getProductByStripeId"))
      return { accountId: "acct_seller" };
    return null;
  });
  s.retrieve.mockImplementation(async (id: string) => {
    if (id === "price_c") throw { code: "resource_missing" };
    return { id };
  });
  await expect(
    s.client.createCheckoutSession(
      s.ctx,
      request({
        destinationAccountId: "acct_seller",
        lineItems: [...slots.slice(0, 2), ...slots],
      }),
    ),
  ).rejects.toThrow("price_c is unavailable on the platform");
  expect(s.retrieve.mock.calls.map(([id]) => id)).toEqual([
    "price_a",
    "price_b",
    "price_c",
  ]);
  expect(s.create).not.toHaveBeenCalled();
});
