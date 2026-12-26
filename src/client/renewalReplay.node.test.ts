import { afterEach, expect, it } from "vitest";
import { components } from "../../example/convex/_generated/api.js";
import { BetterStripe } from "./node.js";
import { declaredInputs } from "./billing/renewalAttach/internal/test-fixtures/attachEntries.js";
import { attachmentFixture } from "./renewalAttachmentTestHelpers.js";
import {
  applied,
  authorizationQuery,
  host,
  interrupted,
  LOST,
  policy,
  refs,
  restoreProvider,
  stripeError,
  type Data,
} from "./renewalReplayTestHelpers.js";

afterEach(restoreProvider);

it.each([
  ["an authentication error", 401, "authentication_error", "unknown"],
  ["a rate limit", 429, "rate_limit_error", "unknown"],
  ["a server error", 500, "api_error", "unknown"],
  ["an idempotency conflict", 409, "idempotency_error", "conflict"],
  ["a changed request under the key", 400, "idempotency_error", "conflict"],
])("does not read %s as a refusal", async (_name, status, type, outcome) => {
  await interrupted("attach", LOST, async (h) => {
    h.f.provider.reply = ({ method }: Data) =>
      method === "POST" ? stripeError(status, type) : undefined;
    expect((await h.replay()).status).toBe(outcome);
    expect(await h.status()).toMatchObject({
      status: "unknown",
      refusal: null,
      replay: { used: true },
    });
  });
});

it.each(["attach", "configure"] as const)(
  "does not replay %s while a customer setting differs",
  async (stage) => {
    await interrupted(stage, LOST, async (h) => {
      const customer = structuredClone(
        declaredInputs("PUBLIC-ATTACH").original.originalBundle
          .wireBillingCustomer,
      ) as Data;
      h.f.provider.reply = ({ path }: Data) =>
        path.startsWith("/v1/customers/") ? customer : undefined;
      const { balance } = customer;
      customer.balance = -500;
      expect(await h.replay()).toMatchObject({
        reason: "provider_state_changed",
      });
      customer.balance = balance;
      expect(await h.replay()).toMatchObject({ replayed: true });
    });
  },
);

it("refuses a schedule that is neither the baseline nor this change", async () => {
  await interrupted("configure", LOST, async (h) => {
    applied(h.f, "configure");
    h.f.provider.schedule.phases[1].items[0].price = "price_foreign";
    expect(await h.replay()).toMatchObject({
      reason: "provider_state_changed",
    });
    expect(h.writes()).toHaveLength(1);
  });
});

it.each([null, "sub_sched_foreign"])(
  "refuses configuration once the subscription's schedule is %s",
  async (schedule) => {
    await interrupted("configure", LOST, async (h) => {
      h.f.provider.subscription.schedule = schedule;
      expect(await h.replay()).toMatchObject({
        reason: "provider_state_changed",
      });
      expect(h.writes()).toHaveLength(1);
      expect(await h.status()).toMatchObject({ replay: { used: false } });
    });
  },
);

it("retains nothing from a response that belongs to another subscription", async () => {
  await interrupted("attach", LOST, async (h) => {
    h.f.provider.reply = ({ method }: Data) =>
      method === "POST"
        ? { ...h.f.provider.attached, subscription: "sub_foreign" }
        : undefined;
    expect(await h.replay()).toMatchObject({
      status: "unknown",
      reason: "provider_response_unverified",
    });
    const acknowledgement = await h.f.ctx.runQuery(
      refs.queries.readProviderAcknowledgement,
      { operationId: h.operationId as never },
    );
    expect(acknowledgement).toBeNull();
    expect(await h.status()).toMatchObject({
      status: "unknown",
      replay: { used: true },
    });
    expect(await h.replay()).toMatchObject({ reason: "replay_already_used" });
    expect(h.writes()).toHaveLength(2);
  });
});

it("refuses a foreign binding, a live key and an operation that never dispatched", async () => {
  policy.allow = true;
  await attachmentFixture(
    async ({ client, ctx, options, calls }) => {
      const replay = (overrides = {}, sdk = client) =>
        sdk.replayRenewalOperation(ctx, {
          operationId: options.operationId,
          requestBinding: options.requestBinding,
          authorizationQuery,
          ...overrides,
        });
      expect(await replay({ requestBinding: "foreign" })).toMatchObject({
        status: "conflict",
        reason: "request_binding_mismatch",
      });
      const live = new BetterStripe(components.betterStripe, {
        STRIPE_SECRET_KEY: "sk_live_invalid_never_send",
      });
      expect(await replay({}, live)).toMatchObject({
        reason: "test_mode_key_required",
      });
      const status = await ctx.runQuery(refs.queries.readOperationStatus, {
        operationId: options.operationId,
      });
      expect(status).toMatchObject({ status: "prepared", attemptId: null });
      expect(await replay()).toMatchObject({ reason: "never_dispatched" });
      expect(calls).toEqual([]);
    },
    { host },
  );
});

it("finishes a retained response without another provider request", async () => {
  policy.allow = true;
  await attachmentFixture(
    async ({ client, ctx, options, calls }) => {
      expect((await client.attachRenewalSchedule(ctx, options)).status).toBe(
        "timeout",
      );
      const read = () =>
        ctx.runQuery(refs.queries.readOperationStatus, {
          operationId: options.operationId,
        });
      expect(await read()).toMatchObject({ status: "response_retained" });
      const count = calls.length;
      expect(
        await client.replayRenewalOperation(ctx, {
          operationId: options.operationId,
          requestBinding: options.requestBinding,
          authorizationQuery,
        }),
      ).toMatchObject({ status: "attached_incomplete", replayed: false });
      expect(calls).toHaveLength(count);
      expect(await read()).toMatchObject({
        status: "acknowledged",
        replay: { used: false },
      });
    },
    {
      host,
      delayResponseJournalMs: 700,
      record(record) {
        record.timingPolicy.workEndWallMs = Date.now() + 500;
        record.timingPolicy.endWallMs = Date.now() + 600;
      },
    },
  );
});
