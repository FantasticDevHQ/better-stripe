// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { component, webhookRouteFixture } from "./webhookRouteTestHelpers.js";

const SESSION = "cs_expiring";
const EXPIRED = "checkout.session.expired";
const COMPLETED = "checkout.session.completed";

function fixture(...args: Parameters<typeof webhookRouteFixture>) {
  const f = webhookRouteFixture(...args);
  return {
    ...f,
    /** The row the SDK stores when it creates the session. */
    store: (patch: Record<string, unknown> = {}) =>
      f.t.mutation(component.billing.mutations.upsertCheckoutSession, {
        stripeSessionId: SESSION,
        userId: "buyer",
        orgId: "org_buyer",
        accountId: "acct_buyer",
        mode: "payment",
        status: "open",
        priceId: "price_1",
        url: "https://checkout.example/session",
        metadata: { campaign: "spring" },
        ...patch,
      }),
    send: (
      id: string,
      type: string,
      object: Record<string, unknown> = {},
      account?: string,
    ) =>
      f.send(
        id,
        type,
        {
          id: SESSION,
          object: "checkout.session",
          mode: "payment",
          status: type === EXPIRED ? "expired" : "complete",
          payment_status: "unpaid",
          payment_intent: type === EXPIRED ? "pi_unpaid" : null,
          url: null,
          client_secret: null,
          metadata: {},
          ...object,
        },
        { account },
      ),
    row: () => f.checkout(SESSION),
    subscriptions: () =>
      f.t.query(component.billing.queries.listSubscriptions, {}),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  ["platform payment", "payment", undefined],
  ["platform subscription", "subscription", undefined],
  ["connected-account payment", "payment", "acct_seller"],
  ["connected-account subscription", "subscription", "acct_seller"],
])(
  "expires a %s session and keeps its identity",
  async (_name, mode, account) => {
    const f = fixture();
    await f.store({ mode });
    const before = await f.row();
    expect(await f.send("evt_expired", EXPIRED, { mode }, account)).toBe(200);
    expect(await f.row()).toEqual({
      ...before,
      status: "expired",
      paymentStatus: "unpaid",
    });
    expect(await f.ledger("evt_expired")).toBe("processed");
    // Nothing is paid, subscribed or announced as completed.
    expect(await f.payment("pi_unpaid")).toBeNull();
    expect(await f.subscriptions()).toEqual([]);
    expect(await f.calls()).toEqual([]);
  },
);

it("merges session metadata into the stored metadata", async () => {
  const f = fixture();
  await f.store();
  await f.send("evt_expired", EXPIRED, {
    metadata: { userId: "buyer", orgId: "org_buyer", source: "email" },
  });
  expect(await f.row()).toMatchObject({
    status: "expired",
    userId: "buyer",
    orgId: "org_buyer",
    metadata: { campaign: "spring", source: "email" },
  });
});

it("records an expired session the component has not seen before", async () => {
  const f = fixture();
  await f.send("evt_expired", EXPIRED, { metadata: { userId: "buyer" } });
  expect(await f.row()).toMatchObject({ status: "expired", userId: "buyer" });
  expect(await f.calls()).toEqual([]);
});

it("works without registered webhook handlers", async () => {
  const f = fixture({}, { isRegistered: false });
  await f.store();
  expect(await f.send("evt_expired", EXPIRED)).toBe(200);
  expect(await f.row()).toMatchObject({ status: "expired", userId: "buyer" });
});

it("runs hooks once for a replayed event and leaves the row unchanged", async () => {
  const onEvent = vi.fn();
  const onExpired = vi.fn();
  const f = fixture({ onEvent, events: { [EXPIRED]: onExpired } });
  await f.store();
  await f.send("evt_expired", EXPIRED);
  const expired = await f.row();
  expect(await f.send("evt_expired", EXPIRED)).toBe(200);
  expect(onEvent).toHaveBeenCalledTimes(1);
  expect(onExpired).toHaveBeenCalledTimes(1);
  expect(onExpired.mock.calls[0]![1]).toMatchObject({
    type: EXPIRED,
    data: { object: { id: SESSION, status: "expired" } },
  });
  // Stripe can also describe the same expiry in a second event.
  await f.send("evt_expired_again", EXPIRED);
  expect(await f.row()).toEqual(expired);
});

it("retries a failed hook when retryOnHookError selects the event", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const release = vi.fn().mockRejectedValueOnce(new Error("Try again"));
  const f = fixture({
    events: { [EXPIRED]: release },
    retryOnHookError: (event) => event.type === EXPIRED,
  });
  await f.store();
  expect(await f.send("evt_expired", EXPIRED)).toBe(500);
  expect(await f.row()).toMatchObject({ status: "expired" });
  expect(await f.ledger("evt_expired")).toBe("failed");
  expect(await f.send("evt_expired", EXPIRED)).toBe(200);
  expect(await f.ledger("evt_expired")).toBe("processed");
  expect(release).toHaveBeenCalledTimes(2);
});

it("keeps a complete session complete when expired arrives late", async () => {
  const f = fixture();
  await f.store();
  await f.send("evt_completed", COMPLETED);
  const complete = await f.row();
  expect(complete).toMatchObject({ status: "complete" });
  expect(await f.calls()).toEqual([
    "checkout.completed:complete",
    "hook:complete",
  ]);
  expect(await f.send("evt_late", EXPIRED)).toBe(200);
  expect(await f.row()).toEqual(complete);
  expect(await f.calls()).toEqual([
    "checkout.completed:complete",
    "hook:complete",
  ]);
  expect(await f.ledger("evt_late")).toBe("processed");
});

it("keeps an expired session expired when a stale completed event says open", async () => {
  const f = fixture();
  await f.store();
  await f.send("evt_expired", EXPIRED);
  const expired = await f.row();
  expect(await f.send("evt_stale", COMPLETED, { status: "open" })).toBe(200);
  expect(await f.row()).toEqual(expired);
  // Neither the trigger nor the async hook may grant anything.
  expect(await f.calls()).toEqual([]);
});

it.each([
  ["succeeded", "paid"],
  ["failed", "unpaid"],
])(
  "tracks a delayed payment that %s without completing twice",
  async (outcome, paymentStatus) => {
    const f = fixture();
    await f.store();
    await f.send("evt_completed", COMPLETED);
    expect(await f.row()).toMatchObject({
      status: "complete",
      paymentStatus: "unpaid",
    });
    await f.send("evt_async", `checkout.session.async_payment_${outcome}`, {
      payment_status: paymentStatus,
    });
    const settled = await f.row();
    expect(settled).toMatchObject({
      status: "complete",
      paymentStatus,
      userId: "buyer",
      orgId: "org_buyer",
      metadata: { campaign: "spring" },
    });
    // A second completed event, from before the money settled, changes nothing.
    await f.send("evt_completed_late", COMPLETED);
    expect(await f.row()).toEqual(settled);
    expect(
      (await f.calls()).filter(
        (call) => call === "checkout.completed:complete",
      ),
    ).toHaveLength(1);
  },
);

it("does not label an already completed session unpaid when expired is late", async () => {
  const f = fixture();
  // Stored before the payment status was tracked.
  await f.store({ status: "complete" });
  await f.send("evt_late", EXPIRED);
  const row = await f.row();
  expect(row).toMatchObject({ status: "complete" });
  expect(row).not.toHaveProperty("paymentStatus");
});
