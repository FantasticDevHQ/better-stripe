/**
 * Per-request `statementDescriptorSuffix` on payment-mode Checkout: platform
 * charges without a destination, through both create and prepare/execute.
 */
import { componentsGeneric } from "convex/server";
import Stripe from "stripe";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { STRIPE_API_VERSION } from "../constants.js";
import type { Component, RunCtx } from "../helpers.js";
import { BetterStripe } from "../index.js";
import type { CreateCheckoutSessionOptions } from "./checkoutOptions.js";

const split = [
  { destinationAccountId: "acct_store", role: "store" as const, percent: 80 },
  { destinationAccountId: "acct_aff", role: "affiliate" as const, percent: 10 },
];
const options: CreateCheckoutSessionOptions = {
  userId: "buyer_one",
  accountId: "acct_buyer",
  stripePriceId: "price_one",
  mode: "payment",
  returnUrl: "https://example.com/return",
  metadata: { intentId: "intent_one", bsSplit: "forged" },
};
const owned = { userId: "buyer_one", intentId: "intent_one" };

/** Real SDK serialization over a controlled fetch; no request leaves the test. */
function setup(defaultSuffix?: string) {
  const requests: { path: string; key: string | null; body: string }[] = [];
  const respond = vi.fn(
    () =>
      new Response(JSON.stringify({ id: "cs_one", status: "open" }), {
        headers: { "content-type": "application/json" },
      }),
  );
  const provider = new Stripe("sk_test_controlled", {
    apiVersion: STRIPE_API_VERSION as never,
    maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient((async (
      url: string,
      init: RequestInit,
    ) => {
      requests.push({
        path: new URL(url).pathname,
        key: new Headers(init.headers).get("idempotency-key"),
        body: String(init.body ?? ""),
      });
      return respond();
    }) as never),
  });
  const account = { statementDescriptor: undefined as string | undefined };
  const runQuery = vi.fn(async (ref: Record<symbol, string>) =>
    ref[Symbol.for("toReferencePath")].endsWith("getAccountByStripeId")
      ? account
      : null,
  );
  const runMutation = vi.fn().mockResolvedValue(null);
  const ctx = { runQuery, runMutation } as unknown as RunCtx;
  const client = (suffix = defaultSuffix) => {
    const value = new BetterStripe(
      componentsGeneric().betterStripe as unknown as Component as never,
      {
        STRIPE_SECRET_KEY: "sk_test_controlled",
        platformFee: { percent: 5 },
        statementDescriptorSuffix: suffix,
      },
    );
    vi.spyOn(
      value as unknown as { stripe: () => Stripe },
      "stripe",
    ).mockReturnValue(provider);
    return value;
  };
  const sent = (index = 0) =>
    Object.fromEntries(new URLSearchParams(requests[index].body));
  return { requests, respond, account, runMutation, ctx, client, sent };
}
let s: ReturnType<typeof setup>;
beforeEach(() => {
  s = setup("PLATFORM DEF");
});

const SUFFIX = "payment_intent_data[statement_descriptor_suffix]";
/** Both public entry points must refuse the same input before any write. */
async function expectRefusal(opts: unknown, message: RegExp) {
  const typed = opts as CreateCheckoutSessionOptions;
  await expect(s.client().createCheckoutSession(s.ctx, typed)).rejects.toThrow(
    message,
  );
  await expect(
    s.client().checkoutRequests.prepare(s.ctx, typed),
  ).rejects.toThrow(message);
  expect(s.requests).toEqual([]);
  expect(s.runMutation).not.toHaveBeenCalled();
}

it("exposes an optional string on the public option type", () => {
  expectTypeOf<
    CreateCheckoutSessionOptions["statementDescriptorSuffix"]
  >().toEqualTypeOf<string | undefined>();
});

describe("platform charges without a destination", () => {
  it("sends the trimmed suffix and caller key for a plain platform payment", async () => {
    await s.client().createCheckoutSession(s.ctx, {
      ...options,
      statementDescriptorSuffix: "  ACME STORE ",
      idempotencyKey: "order:one",
    });
    expect(s.requests).toMatchObject([
      { path: "/v1/checkout/sessions", key: "order:one" },
    ]);
    expect(s.sent()).toMatchObject({
      [SUFFIX]: "ACME STORE",
      customer_account: "acct_buyer",
      "line_items[0][price]": "price_one",
      "payment_intent_data[metadata][userId]": "buyer_one",
      "payment_intent_data[metadata][intentId]": "intent_one",
    });
    expect(s.requests[0].body).not.toMatch(
      /transfer_data|on_behalf_of|application_fee|bsSplit/,
    );
  });

  it("keeps split routing, fee markers and the persisted row", async () => {
    const run = async (statementDescriptorSuffix?: string) => {
      s = setup("PLATFORM DEF");
      await s.client().createCheckoutSession(s.ctx, {
        ...options,
        split,
        statementDescriptorSuffix,
      });
      return { sent: s.sent(), row: s.runMutation.mock.calls[0][1] };
    };
    const omitted = await run();
    const explicit = await run("ACME STORE");
    expect(omitted.sent).not.toHaveProperty([SUFFIX]);
    expect(explicit.sent).toEqual({ ...omitted.sent, [SUFFIX]: "ACME STORE" });
    expect(explicit.sent["payment_intent_data[metadata][bsSplit]"]).toBe(
      JSON.stringify(split),
    );
    expect(explicit.row).toEqual(omitted.row);
    expect(explicit.row).toMatchObject({
      chargeType: "separate",
      splitRecipients: split,
    });
  });

  it("applies one suffix to a payment with several line items", async () => {
    const { stripePriceId: _single, ...rest } = options;
    const prepared = await s.client().checkoutRequests.prepare(s.ctx, {
      ...rest,
      lineItems: [
        { stripePriceId: "price_one" },
        { stripePriceId: "price_two", quantity: 2 },
      ],
      statementDescriptorSuffix: "ACME STORE",
    } as CreateCheckoutSessionOptions);
    await s.client().checkoutRequests.execute(s.ctx, {
      prepared,
      idempotencyKey: "intent:lines",
    });
    expect(s.sent()).toMatchObject({
      [SUFFIX]: "ACME STORE",
      "line_items[0][price]": "price_one",
      "line_items[1][price]": "price_two",
      "line_items[1][quantity]": "2",
    });
  });

  it("does not apply the platform default when omitted", async () => {
    await s.client().createCheckoutSession(s.ctx, options);
    expect(s.sent()).not.toHaveProperty([SUFFIX]);
  });
});

describe("refusals before any provider or component write", () => {
  it.each(["", "   ", "1234", "BAD*NAME", "CAFÉ", "A".repeat(23)])(
    "invalid suffix %j",
    async (statementDescriptorSuffix) => {
      await expectRefusal(
        { ...options, statementDescriptorSuffix },
        /Invalid statement descriptor suffix/,
      );
    },
  );
  it.each([null, 42, {}])("non-string suffix %j", async (value) => {
    await expectRefusal(
      { ...options, statementDescriptorSuffix: value },
      /must be a string/,
    );
  });
  it.each(["subscription", "setup"])("%s mode", async (mode) => {
    await expectRefusal(
      { ...options, mode, statementDescriptorSuffix: "ACME" },
      /only supported for payment-mode/,
    );
  });
  it.each([
    ["a destination", { destinationAccountId: "acct_store" }],
    ["a single-recipient split", { split: split.slice(0, 1) }],
    [
      "a destination beside a split",
      { destinationAccountId: "acct_store", split },
    ],
  ])("%s", async (_name, routing) => {
    await expectRefusal(
      { ...options, ...routing, statementDescriptorSuffix: "ACME" },
      /not supported with a destination/,
    );
  });
  it.each<[Record<string, unknown>, RegExp]>([
    [{ mode: "setup" }, /sessionOverrides.mode/],
    [{ payment_intent_data: null }, /payment_intent_data/],
    ...[
      { statement_descriptor_suffix: "OTHER" },
      { statement_descriptor_suffix: "" },
      { statement_descriptor_suffix: null },
      { statement_descriptor: "FULL NAME" },
      { transfer_data: { destination: "acct_store" } },
      { on_behalf_of: "acct_store" },
    ].map((nested): [Record<string, unknown>, RegExp] => [
      { payment_intent_data: { metadata: owned, ...nested } },
      new RegExp(Object.keys(nested)[0]),
    ]),
  ])("contradictory override %j", async (sessionOverrides, message) => {
    await expectRefusal(
      { ...options, sessionOverrides, statementDescriptorSuffix: "ACME" },
      message,
    );
  });
});

describe("nested override precedence", () => {
  it.each([{}, { statement_descriptor_suffix: "ACME" }])(
    "adds the suffix beside other nested fields %j",
    async (nested) => {
      const payment_intent_data = {
        metadata: { ...owned, note: "kept" },
        description: "Order",
        ...nested,
      };
      const sessionOverrides = { payment_intent_data };
      const prepared = await s.client().checkoutRequests.prepare(s.ctx, {
        ...options,
        sessionOverrides,
        statementDescriptorSuffix: "ACME",
      });
      expect(prepared.request.payment_intent_data).toEqual({
        ...payment_intent_data,
        statement_descriptor_suffix: "ACME",
      });
      // The caller's own override object is never mutated.
      expect(sessionOverrides.payment_intent_data).toEqual({
        metadata: { ...owned, note: "kept" },
        description: "Order",
        ...nested,
      });
    },
  );
  it("still refuses overrides that drop split routing metadata", async () => {
    await expect(
      s.client().checkoutRequests.prepare(s.ctx, {
        ...options,
        split,
        sessionOverrides: { payment_intent_data: { metadata: owned } },
        statementDescriptorSuffix: "ACME",
      }),
    ).rejects.toThrow("routing metadata does not match");
  });
  it("leaves an override-only suffix untouched when the option is omitted", async () => {
    await s.client().createCheckoutSession(s.ctx, {
      ...options,
      sessionOverrides: {
        payment_intent_data: { statement_descriptor_suffix: "LEGACY" },
      },
    });
    expect(s.sent()[SUFFIX]).toBe("LEGACY");
  });
});

describe("prepared requests", () => {
  const args = { ...options, split, statementDescriptorSuffix: " ACME STORE " };

  it("captures the suffix without writes and retries the same request and key after defaults change", async () => {
    const prepared = JSON.parse(
      JSON.stringify(await s.client().checkoutRequests.prepare(s.ctx, args)),
    );
    expect(s.requests).toEqual([]);
    expect(s.runMutation).not.toHaveBeenCalled();
    s.account.statementDescriptor = "CHANGED STORE";
    const execute = () =>
      s.client("CHANGED DEF").checkoutRequests.execute(s.ctx, {
        prepared,
        idempotencyKey: "intent:one",
      });
    s.runMutation.mockRejectedValueOnce(new Error("lost response"));
    await expect(execute()).rejects.toThrow("lost response");
    await execute();
    expect(s.requests).toHaveLength(2);
    expect(s.requests[1]).toEqual(s.requests[0]);
    expect(s.requests[0].key).toBe("intent:one");
    expect(s.sent()[SUFFIX]).toBe("ACME STORE");
  });

  it("surfaces a provider error after one request", async () => {
    const prepared = await s.client().checkoutRequests.prepare(s.ctx, args);
    s.respond.mockImplementationOnce(
      () =>
        new Response(
          JSON.stringify({
            error: { type: "invalid_request_error", message: "bad suffix" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
    );
    await expect(
      s.client().checkoutRequests.execute(s.ctx, {
        prepared,
        idempotencyKey: "intent:one",
      }),
    ).rejects.toThrow("bad suffix");
    expect(s.requests).toHaveLength(1);
    expect(s.runMutation).not.toHaveBeenCalled();
  });

  it("refuses a snapshot whose suffix was changed or removed", async () => {
    const prepared = await s.client().checkoutRequests.prepare(s.ctx, args);
    for (const suffix of ["OTHER", undefined]) {
      const changed = structuredClone(prepared);
      changed.request.payment_intent_data!.statement_descriptor_suffix = suffix;
      await expect(
        s.client().checkoutRequests.execute(s.ctx, {
          prepared: changed,
          idempotencyKey: "intent:one",
        }),
      ).rejects.toThrow("does not match its bound context");
    }
    expect(s.requests).toEqual([]);
  });

  it("executes a literal version 1 snapshot stored before the option existed", async () => {
    const metadata = { userId: "buyer_one" };
    const request = {
      mode: "payment",
      line_items: [{ price: "price_one", quantity: 1 }],
      metadata,
      payment_intent_data: {
        metadata,
        transfer_data: { destination: "acct_store" },
        statement_descriptor_suffix: "STORED",
      },
      ui_mode: "embedded_page",
      return_url: "https://example.com/return",
    };
    await s.client().checkoutRequests.execute(s.ctx, {
      prepared: {
        version: 1,
        request,
        options: {
          userId: "buyer_one",
          stripePriceId: "price_one",
          mode: "payment",
          returnUrl: "https://example.com/return",
          destinationAccountId: "acct_store",
          defaultStatementDescriptorSuffix: "OLD DEFAULT",
        },
        descriptor: { value: "STORED" },
        routingMetadata: { payment: metadata },
        row: {
          userId: "buyer_one",
          priceId: "price_one",
          chargeType: "destination",
          destinationAccountId: "acct_store",
          metadata,
        },
      } as never,
      idempotencyKey: "stored:one",
    });
    expect(s.sent()[SUFFIX]).toBe("STORED");
  });
});

it.each([
  ["STORE NAME", "STORE NAME"],
  [undefined, "PLATFORM DEF"],
])(
  "keeps destination resolution for a stored suffix of %j",
  async (stored, expected) => {
    s.account.statementDescriptor = stored;
    await s.client().createCheckoutSession(s.ctx, {
      ...options,
      destinationAccountId: "acct_store",
      amount: 1000,
    });
    expect(s.sent()).toMatchObject({
      [SUFFIX]: expected,
      "payment_intent_data[transfer_data][destination]": "acct_store",
      "payment_intent_data[application_fee_amount]": "50",
    });
  },
);
