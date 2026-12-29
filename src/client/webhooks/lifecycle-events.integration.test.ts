// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BETTER_STRIPE_PASSTHROUGH_EVENTS,
  BETTER_STRIPE_WEBHOOK_EVENTS,
} from "../index.js";
import { webhookRouteFixture as fixture } from "./webhookRouteTestHelpers.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("payments in progress", () => {
  const intent = (status: string, patch: Record<string, unknown> = {}) => ({
    id: "pi_1",
    object: "payment_intent",
    amount: 2000,
    currency: "usd",
    status,
    metadata: { userId: "buyer" },
    ...patch,
  });

  it.each(["requires_action", "processing"])(
    "stores %s, then announces the payment once when it succeeds",
    async (status) => {
      const f = fixture();
      const type = `payment_intent.${status}`;
      expect(await f.send("evt_1", type, intent(status))).toBe(200);
      expect(await f.payment("pi_1")).toMatchObject({
        status,
        userId: "buyer",
        amount: 2000,
        isAwaitingOutcome: true,
      });
      expect(await f.calls()).toEqual([]);

      await f.send("evt_2", "payment_intent.succeeded", intent("succeeded"));
      const paid = await f.payment("pi_1");
      expect(paid).toMatchObject({ status: "succeeded" });
      expect(paid).not.toHaveProperty("isAwaitingOutcome");
      expect(await f.calls()).toEqual(["payment.create:succeeded"]);

      // Delivered late: the paid row and the trigger stay as they are.
      expect(await f.send("evt_3", type, intent(status))).toBe(200);
      expect(await f.payment("pi_1")).toEqual(paid);
      expect(await f.calls()).toEqual(["payment.create:succeeded"]);
      expect(await f.ledger("evt_3")).toBe("processed");
    },
  );

  it("keeps a canceled payment canceled", async () => {
    const f = fixture();
    await f.send("evt_1", "payment_intent.canceled", intent("canceled"));
    await f.send("evt_2", "payment_intent.processing", intent("processing"));
    expect(await f.payment("pi_1")).toMatchObject({ status: "canceled" });
    expect(await f.calls()).toEqual(["payment.create:canceled"]);
  });

  it("does not announce a payment again when a failed one is retried", async () => {
    const f = fixture();
    const failed = intent("requires_payment_method");
    await f.send(
      "evt_1",
      "payment_intent.requires_action",
      intent("requires_action"),
    );
    await f.send("evt_2", "payment_intent.payment_failed", failed);
    await f.send("evt_3", "payment_intent.processing", intent("processing"));
    expect(await f.payment("pi_1")).toMatchObject({ status: "processing" });
    await f.send("evt_4", "payment_intent.succeeded", intent("succeeded"));
    expect(await f.calls()).toEqual(["payment.create:requires_action"]);
    expect(await f.payment("pi_1")).toMatchObject({ status: "succeeded" });
  });
});

describe("invoices", () => {
  const invoice = (status: string) => ({
    id: "in_1",
    object: "invoice",
    currency: "usd",
    amount_due: 2000,
    amount_paid: status === "paid" ? 2000 : 0,
    status,
    metadata: { userId: "buyer" },
  });

  it.each([
    ["invoice.payment_action_required", "open"],
    ["invoice.voided", "void"],
    ["invoice.marked_uncollectible", "uncollectible"],
  ])("%s stores the invoice as %s", async (type, status) => {
    const f = fixture();
    await f.send("evt_1", "invoice.finalized", invoice("open"));
    expect(await f.send("evt_2", type, invoice(status))).toBe(200);
    expect(await f.invoice("in_1")).toMatchObject({ status, userId: "buyer" });
    expect(await f.calls()).toEqual([
      "invoice.create:open",
      `invoice.update:${status}`,
    ]);
  });

  it.each([
    ["invoice.paid", "paid"],
    ["invoice.voided", "void"],
    ["invoice.marked_uncollectible", "uncollectible"],
  ])("a late open invoice does not undo %s", async (type, status) => {
    const f = fixture();
    await f.send("evt_1", type, invoice(status));
    const settled = await f.invoice("in_1");
    const late = "invoice.payment_action_required";
    expect(await f.send("evt_2", late, invoice("open"))).toBe(200);
    expect(await f.invoice("in_1")).toEqual(settled);
    expect(await f.calls()).toEqual([`invoice.create:${status}`]);
  });

  it("an uncollectible invoice can still be paid", async () => {
    const f = fixture();
    const type = "invoice.marked_uncollectible";
    await f.send("evt_1", type, invoice("uncollectible"));
    await f.send("evt_2", "invoice.paid", invoice("paid"));
    expect(await f.invoice("in_1")).toMatchObject({ status: "paid" });
  });
});

it("pauses and resumes a subscription in event order", async () => {
  const f = fixture();
  const send = (id: string, name: string, status: string, created: number) =>
    f.send(
      id,
      `customer.subscription.${name}`,
      {
        id: "sub_1",
        object: "subscription",
        status,
        cancel_at_period_end: false,
        metadata: { userId: "buyer" },
        items: { data: [] },
      },
      { created },
    );
  await send("evt_1", "created", "trialing", 100);
  await send("evt_2", "paused", "paused", 200);
  expect(await f.subscription("sub_1")).toMatchObject({ status: "paused" });
  await send("evt_3", "resumed", "active", 300);
  const resumed = await f.subscription("sub_1");
  expect(resumed).toMatchObject({ status: "active", lastEventCreated: 300 });
  // A late pause is skipped.
  await send("evt_4", "paused", "paused", 250);
  expect(await f.subscription("sub_1")).toEqual(resumed);
  expect(await f.calls()).toEqual([
    "subscription.create:trialing",
    "subscription.update:paused",
    "subscription.update:active",
  ]);
});

describe("catalog deletion", () => {
  const product = {
    id: "prod_1",
    object: "product",
    name: "Plan",
    active: true,
    metadata: {},
  };
  const price = {
    id: "price_1",
    object: "price",
    product: "prod_1",
    unit_amount: 900,
    currency: "usd",
    active: true,
    type: "one_time",
    billing_scheme: "per_unit",
    metadata: {},
  };

  it("keeps deleted rows, inactive, and ignores older events", async () => {
    const f = fixture();
    await f.send("evt_1", "product.created", product);
    await f.send("evt_2", "price.created", price);
    const stored = { product: await f.product("prod_1") };

    await f.send("evt_3", "price.deleted", price, { created: 200 });
    await f.send("evt_4", "product.deleted", product, { created: 201 });
    const gone = {
      product: await f.product("prod_1"),
      price: await f.price("price_1"),
    };
    expect(gone.product).toEqual({
      ...stored.product,
      active: false,
      deletedAt: 201,
    });
    // The price still points at the product row it always did.
    expect(gone.price).toMatchObject({
      active: false,
      deletedAt: 200,
      productId: stored.product!._id,
    });

    await f.send("evt_5", "product.updated", product, { created: 150 });
    await f.send("evt_6", "price.updated", price, { created: 150 });
    expect(await f.product("prod_1")).toEqual(gone.product);
    expect(await f.price("price_1")).toEqual(gone.price);
    expect(await f.calls()).toEqual([
      "product.create:true",
      "price.create:true",
      "price.update:false",
      "product.update:false",
    ]);
  });

  it("does not create an active product when created arrives after deleted", async () => {
    const f = fixture();
    await f.send("evt_1", "product.deleted", product, { created: 200 });
    await f.send("evt_2", "product.created", product, { created: 100 });
    expect(await f.product("prod_1")).toMatchObject({ active: false });
  });

  it("restores a product created again with the same ID", async () => {
    const f = fixture();
    await f.send("evt_1", "product.deleted", product, { created: 200 });
    await f.send("evt_2", "product.created", product, { created: 300 });
    const row = await f.product("prod_1");
    expect(row).toMatchObject({ active: true });
    expect(row).not.toHaveProperty("deletedAt");
  });
});

describe("passthrough events", () => {
  // An upcoming invoice has no ID, and belongs to a managed subscription here.
  const object = (type: string) =>
    type === "invoice.upcoming"
      ? {
          object: "invoice",
          status: "draft",
          parent: {
            subscription_details: {
              subscription: "sub_1",
              metadata: { bsUsageIntent: "a".repeat(64) },
            },
          },
        }
      : { id: "obj_1", object: type.split(".")[0], metadata: {} };

  it.each(BETTER_STRIPE_PASSTHROUGH_EVENTS)(
    "%s is subscribed, forwarded once and stores nothing",
    async (type) => {
      const logs = (["info", "warn", "error"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => {}),
      );
      const onEvent = vi.fn();
      const onType = vi.fn();
      const f = fixture({ onEvent, events: { [type]: onType } });
      expect(BETTER_STRIPE_WEBHOOK_EVENTS).toContain(type);
      expect(await f.send("evt_1", type, object(type))).toBe(200);
      expect(await f.send("evt_1", type, object(type))).toBe(200);
      expect(onEvent).toHaveBeenCalledTimes(1);
      expect(onType).toHaveBeenCalledTimes(1);
      expect(onType.mock.calls[0]![1]).toMatchObject({
        id: "evt_1",
        type,
        data: { object: object(type) },
      });
      expect(await f.ledger("evt_1")).toBe("processed");
      expect(await f.calls()).toEqual([]);
      const [info, warn, error] = logs;
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(info!.mock.calls.join()).not.toContain("Unhandled");
    },
  );

  it("forwards an event the package does not subscribe to by default", async () => {
    const onType = vi.fn();
    const f = fixture({ events: { "customer.updated": onType } });
    expect(await f.send("evt_1", "customer.updated", { id: "cus_1" })).toBe(
      200,
    );
    expect(onType).toHaveBeenCalledTimes(1);
  });

  it("retries a failed callback when retryOnHookError selects the event", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const type = "subscription_schedule.updated";
    const sync = vi.fn().mockRejectedValueOnce(new Error("Try again"));
    const f = fixture({
      events: { [type]: sync },
      retryOnHookError: (event) => event.type === type,
    });
    expect(await f.send("evt_1", type, object(type))).toBe(500);
    expect(await f.ledger("evt_1")).toBe("failed");
    expect(await f.send("evt_1", type, object(type))).toBe(200);
    expect(await f.ledger("evt_1")).toBe("processed");
    expect(sync).toHaveBeenCalledTimes(2);
  });
});
