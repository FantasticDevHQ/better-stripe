import { makeFunctionReference, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { components } from "../../example/convex/_generated/api.js";
import { BetterStripe } from "./node.js";
import { observationFixture } from "./renewalObservationTestHelpers.js";
import type { ReplayRenewalOperationOptions } from "./renewalReplayTypes.js";

/** Every replay test replaces the clock and `fetch`. */
export function restoreProvider() {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

export type Data = Record<string, any>;
type Observed = Parameters<Parameters<typeof observationFixture>[0]>[0];
type Stage = "attach" | "configure";
export const refs = components.betterStripe.renewalOperations;
const MINUTE = 60;
const DAY = 86_400;

export const stripeError = (status: number, type: string, code?: string) =>
  new Response(
    JSON.stringify({ error: { type, code, message: "Provider text" } }),
    {
      status,
      headers: {
        "content-type": "application/json",
        "request-id": "req_fixture",
      },
    },
  );
const REFUSED = () =>
  stripeError(400, "invalid_request_error", "resource_missing");
export const LOST = () => {
  throw new TypeError("Connection closed");
};

/** The host allows exactly what `policy` allows and records every request. */
export const policy = { allow: true as unknown, grants: [] as Data[] };
export const authorizationQuery = makeFunctionReference<"query">(
  "attachmentHost:replay",
) as unknown as ReplayRenewalOperationOptions["authorizationQuery"];
export const host = {
  replay: queryGeneric({
    args: v.any(),
    handler: (_ctx, args: Data) => {
      policy.grants.push(args);
      return policy.allow;
    },
  }),
};

/** One stage, interrupted: `first` answers its only original write. */
export async function interrupted(
  stage: Stage,
  first: (() => unknown) | null,
  work: (h: {
    f: Observed;
    operationId: string;
    /** Provider writes of this stage, as sent. */
    writes: () => Observed["calls"];
    status: () => Promise<Data>;
    replay: (
      overrides?: Partial<ReplayRenewalOperationOptions>,
    ) => Promise<Data>;
    /** Seconds after the original dispatch. */
    later: (seconds: number) => void;
    original: Data;
  }) => Promise<void>,
) {
  policy.allow = true;
  policy.grants = [];
  await observationFixture(
    async (f) => {
      if (stage === "configure") await f.attach();
      const options =
        stage === "configure" ? await f.prepareConfigure() : f.options;
      const path =
        stage === "configure"
          ? `/v1/subscription_schedules/${f.provider.attached.id}`
          : "/v1/subscription_schedules";
      const writes = () =>
        f.calls.filter((call) => call.method === "POST" && call.path === path);
      f.provider.reply = ({ method }: Data) =>
        method === "POST" ? first?.() : undefined;
      const original =
        stage === "configure"
          ? await f.client.configureRenewalSchedule(f.ctx, options as never)
          : await f.client.attachRenewalSchedule(f.ctx, f.options);
      f.provider.reply = null;
      f.provider.live = true;
      f.provider.schedule ??= structuredClone(f.provider.attached);
      const dispatched = Date.now() / 1000;
      // A new SDK instance: nothing of the first process is left but the journal.
      const restarted = new BetterStripe(components.betterStripe, {
        STRIPE_SECRET_KEY: "sk_test_public_restarted",
      });
      const { operationId, requestBinding } = options;
      const later = (seconds: number) => f.at(dispatched + seconds);
      later(10 * MINUTE);
      await work({
        f,
        operationId,
        writes,
        original,
        later,
        status: async () =>
          (await f.ctx.runQuery(refs.queries.readOperationStatus, {
            operationId,
          }))!,
        replay: (overrides) =>
          restarted.replayRenewalOperation(f.ctx, {
            operationId,
            requestBinding,
            authorizationQuery,
            ...overrides,
          }),
      });
    },
    {},
    host,
  );
}
/** Stripe applied the lost write, so its reads already show the result. */
export function applied(f: Observed, stage: Stage) {
  f.provider.schedule = structuredClone(
    stage === "attach" ? f.provider.attached : f.provider.configured,
  );
  f.provider.subscription.schedule = f.provider.attached.id;
  f.scope.scheduleId = f.provider.attached.id;
}
const acknowledgedAs = {
  attach: "attached_incomplete",
  configure: "configure_acknowledged",
} as const;

/** The same guarantees for each stage. One file per stage keeps CI parallel. */
export function describeReplay(stage: Stage) {
  // Each test runs the real SDK and journal up to four times.
  describe(`${stage} after a restart`, { timeout: 30_000 }, () => {
    it("reads an acknowledged operation and never sends it again", async () => {
      await interrupted(stage, null, async (h) => {
        expect(h.original.status).toBe(acknowledgedAs[stage]);
        expect(await h.status()).toMatchObject({
          stage,
          status: "acknowledged",
          refusal: null,
          replay: { used: false },
        });
        const result = await h.replay();
        expect(result).toMatchObject({
          status: acknowledgedAs[stage],
          replayed: false,
        });
        expect(result.receipt).toEqual(h.original.receipt);
        expect(h.writes()).toHaveLength(1);
        expect(await h.status()).toMatchObject({ replay: { used: false } });
      });
    });

    it("reads a refused operation and never sends it again", async () => {
      await interrupted(stage, REFUSED, async (h) => {
        expect(h.original).toMatchObject({
          status: "unknown",
          reason: "provider_refused",
        });
        const refusal = {
          statusCode: 400,
          type: "StripeInvalidRequestError",
        };
        expect(await h.status()).toMatchObject({ status: "refused", refusal });
        expect(await h.replay()).toMatchObject({
          status: "refused",
          replayed: false,
          refusal,
        });
        expect(h.writes()).toHaveLength(1);
      });
    });

    it.each([
      ["Stripe applied the lost request", true],
      ["Stripe never received the request", false],
    ])("replays an unknown operation once: %s", async (_name, wasApplied) => {
      await interrupted(stage, LOST, async (h) => {
        expect(h.original.status).toBe("unknown");
        expect(await h.status()).toMatchObject({ status: "unknown" });
        expect(h.writes()).toHaveLength(1);
        if (wasApplied) applied(h.f, stage);
        expect(await h.replay()).toMatchObject({
          status: acknowledgedAs[stage],
          replayed: true,
        });
        // The complete original identity: path, key and body.
        const [first, second, ...rest] = h.writes();
        expect(rest).toEqual([]);
        expect(second).toEqual(first);
        expect(second.key).toBeTruthy();
        expect(await h.status()).toMatchObject({
          status: "acknowledged",
          replay: { used: true },
        });
        // Observation accepts the recovered evidence like an ordinary one.
        applied(h.f, stage);
        expect(await h.f.observe()).toMatchObject({
          status: stage === "attach" ? "attached_incomplete" : "pending",
        });
        expect(await h.replay()).toMatchObject({ replayed: false });
        expect(h.writes()).toHaveLength(2);
      });
    });

    it("uses the only replay even when its response is lost too", async () => {
      await interrupted(stage, LOST, async (h) => {
        h.f.provider.reply = ({ method }: Data) =>
          method === "POST" ? LOST() : undefined;
        expect(await h.replay()).toMatchObject({
          status: "unknown",
          reason: "replay_not_acknowledged",
        });
        expect(await h.status()).toMatchObject({
          status: "unknown",
          replay: { used: true },
        });
        h.f.provider.reply = null;
        expect(await h.replay()).toMatchObject({
          status: "not_replayed",
          reason: "replay_already_used",
        });
        expect(h.writes()).toHaveLength(2);
      });
    });

    it("retains a refusal of the replay", async () => {
      await interrupted(stage, LOST, async (h) => {
        h.f.provider.reply = ({ method }: Data) =>
          method === "POST" ? REFUSED() : undefined;
        expect(await h.replay()).toMatchObject({
          status: "refused",
          replayed: true,
          refusal: { statusCode: 400 },
        });
        expect(await h.status()).toMatchObject({ status: "refused" });
        expect((await h.replay()).status).toBe("refused");
        expect(h.writes()).toHaveLength(2);
      });
    });

    it("lets only one of two concurrent replays send", async () => {
      await interrupted(stage, LOST, async (h) => {
        const results = await Promise.all([h.replay(), h.replay()]);
        expect(results.filter((row) => row.replayed)).toHaveLength(1);
        expect(h.writes()).toHaveLength(2);
      });
    });

    it("asks the host for exactly this operation before anything else", async () => {
      await interrupted(stage, LOST, async (h) => {
        const count = h.f.calls.length;
        for (const denied of [false, null, "true"]) {
          policy.allow = denied;
          expect(await h.replay()).toMatchObject({ reason: "not_authorized" });
        }
        expect(h.f.calls).toHaveLength(count);
        expect(await h.status()).toMatchObject({ replay: { used: false } });
        expect(policy.grants[0]).toMatchObject({
          capability: "renewal_replay_v1",
          stage,
          operationId: h.operationId,
          attachmentOperationId:
            stage === "configure" ? h.f.options.operationId : null,
          authorizationId: "consent",
          authorizationRevision: 1,
          expected: { subscriptionId: "sub_original" },
        });
      });
    });

    it("refuses outside the fixed window without using the replay", async () => {
      await interrupted(stage, LOST, async (h) => {
        const count = h.f.calls.length;
        h.later(MINUTE);
        expect(await h.replay()).toMatchObject({
          reason: "replay_not_open_yet",
        });
        h.later(DAY - MINUTE);
        expect(await h.replay()).toMatchObject({
          reason: "replay_window_closed",
        });
        expect(h.f.calls).toHaveLength(count);
        h.later(DAY - MINUTE - 1);
        expect(await h.replay()).toMatchObject({ replayed: true });
      });
    });

    it("refuses changed terms and failed reads without using the replay", async () => {
      await interrupted(stage, LOST, async (h) => {
        const item = h.f.provider.subscription.items.data[0];
        item.quantity++;
        expect(await h.replay()).toMatchObject({
          reason: "provider_state_changed",
        });
        item.quantity--;
        h.f.provider.failures["/v1/subscriptions/sub_original"] = 500;
        expect(await h.replay()).toMatchObject({
          reason: "provider_read_failed",
        });
        expect(h.writes()).toHaveLength(1);
        expect(await h.status()).toMatchObject({ replay: { used: false } });
        h.f.provider.failures = {};
        expect(await h.replay()).toMatchObject({ replayed: true });
      });
    });
  });
}
