// @vitest-environment edge-runtime
// Off-session charges of a saved card: the real SDK and component database,
// with only Stripe's HTTP responses synthetic (paymentControl.fixtures.ts).
import { expect, it } from "vitest";
import { fixture, guest } from "./paymentControlHarness.fixtures.js";

async function savedCard(paymentMethodId: string) {
  const f = await fixture();
  const { paymentIntentId } = await f.client.paymentControl.prepare(f.ctx, {
    ...guest,
    userId: "buyer",
    customerAccount: "acct_buyer",
    idempotencyKey: "renewal:prepare",
    serverOnlyConfirmation: true,
  });
  const opts = {
    userId: "buyer",
    customerAccount: "acct_buyer",
    paymentIntentId,
    paymentMethodId,
  };
  return { f, opts, paymentIntentId };
}

it("forwards off_session for a saved-card charge", async () => {
  const { f, opts, paymentIntentId } = await savedCard("pm_saved_card");
  expect(
    await f.client.paymentControl.confirm(f.ctx, { ...opts, offSession: true }),
  ).toEqual({ paymentIntentId, status: "succeeded" });
  expect(Object.fromEntries(f.stripe.writes()[1].params)).toEqual({
    payment_method: "pm_saved_card",
    use_stripe_sdk: "true",
    off_session: "true",
  });
});

it.each([undefined, false])(
  "keeps the on-session request unchanged when offSession is %s",
  async (offSession) => {
    const { f, opts, paymentIntentId } = await savedCard("pm_saved_card");
    await f.client.paymentControl.confirm(f.ctx, { ...opts, offSession });
    const confirm = f.stripe.writes()[1];
    expect(Object.fromEntries(confirm.params)).toEqual({
      payment_method: "pm_saved_card",
      use_stripe_sdk: "true",
    });
    expect(confirm.idempotencyKey).toBe(
      `bs-confirm:${paymentIntentId}:pm_saved_card`,
    );
  },
);

it("reports authentication_required, then lets the returning customer authenticate the same card", async () => {
  const { f, opts, paymentIntentId } = await savedCard(
    "pm_needs_authentication",
  );
  expect(
    await f.client.paymentControl.confirm(f.ctx, { ...opts, offSession: true }),
  ).toEqual({
    paymentIntentId,
    status: "requires_payment_method",
    lastPaymentError: {
      type: "card_error",
      code: "authentication_required",
      declineCode: "authentication_required",
      message: "This transaction requires authentication.",
    },
  });
  expect(await f.client.paymentControl.confirm(f.ctx, opts)).toEqual({
    paymentIntentId,
    status: "requires_action",
    clientSecret: `${paymentIntentId}_secret_test`,
  });
  const [, first, second] = f.stripe.writes();
  expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  expect(second.params.has("off_session")).toBe(false);
});

it("surfaces requires_action if Stripe still asks for it off-session", async () => {
  const { f, opts, paymentIntentId } = await savedCard("pm_server_card");
  expect(
    await f.client.paymentControl.confirm(f.ctx, { ...opts, offSession: true }),
  ).toEqual({
    paymentIntentId,
    status: "requires_action",
    clientSecret: `${paymentIntentId}_secret_test`,
  });
});

it("refuses an off-session continuation of customer authentication", async () => {
  const { f, opts } = await savedCard("pm_saved_card");
  const before = f.stripe.calls.length;
  await expect(
    f.client.paymentControl.confirm(f.ctx, {
      ...opts,
      offSession: true,
      afterAuthentication: true,
    }),
  ).rejects.toThrow(/off-session/);
  expect(f.stripe.calls).toHaveLength(before);
});
