import { convexTest } from "convex-test";
import {
  actionGeneric,
  makeFunctionReference,
  queryGeneric,
} from "convex/server";
import { v } from "convex/values";
import { expect } from "vitest";
import {
  BetterStripe,
  prepareRenewalAttachmentOperation,
  prepareRenewalConfigurationOperation,
} from "../src/client/node.js";
import { components } from "../example/convex/_generated/api.js";
import { modules, schema } from "../src/test.js";
import {
  modules as exampleModules,
  schema as exampleSchema,
} from "../example/test.js";

/** What happened to the only original write of one stage. */
export const ATTEMPTS = ["acknowledged", "refused", "applied", "unreceived"];
export const STAGES = ["attach", "configure"];
export const scenarioNames = STAGES.flatMap((stage) =>
  ATTEMPTS.map((attempt) => `${stage}-${attempt}`),
);
const refs = components.betterStripe.renewalOperations;
const ref = (name) => makeFunctionReference(`replaySandbox:${name}`);
const DONE = {
  attach: "attached_incomplete",
  configure: "configure_acknowledged",
};

/**
 * The same host for the live recording and for its playback. `original` and
 * `replay` are separate actions with separate SDK instances: only the journal
 * connects them.
 */
export function createScenario({ stage, expected, approval, apiKey }) {
  const sdk = () =>
    new BetterStripe(components.betterStripe, { STRIPE_SECRET_KEY: apiKey });
  const seconds = () => Math.floor(Date.now() / 1000);
  const authorization = { scope: "sandbox-replay", id: approval, revision: 1 };
  let operation;
  const create = async (ctx, prepared) => {
    const row = await ctx.runMutation(
      refs.mutations.createAuthorizedOperation,
      prepared.createArgs,
    );
    expect(row.status).toBe("created");
    return {
      operationId: row.operationId,
      requestBinding: prepared.requestBinding,
      authorizationQuery: ref("authorize"),
    };
  };
  const action = (handler) =>
    actionGeneric({ args: {}, returns: v.any(), handler });
  const host = {
    authorize: queryGeneric({
      args: v.any(),
      returns: v.boolean(),
      handler: async (ctx, args) =>
        (await ctx.auth.getUserIdentity())?.subject === approval &&
        args.authorizationId === approval &&
        args.expected.subscriptionId === expected.subscriptionId,
    }),
    original: action(async (ctx) => {
      const client = sdk();
      const context = await client.readRenewalPriceReplacementContext(ctx, {
        expected,
      });
      const attachment = await create(
        ctx,
        await prepareRenewalAttachmentOperation({
          preparation: {
            subscription: context.subscription,
            targetPrice: context.targetPrice,
            billingCustomer: context.billingCustomer,
            expected,
            key: approval,
          },
          authorization,
          logicalOperationId: `${approval}:attach`,
          attachKey: `${approval}:attach`,
          firstDispatchedAt: seconds(),
        }),
      );
      operation = attachment;
      const attached = await client.attachRenewalSchedule(ctx, attachment);
      if (stage === "attach") return attached;
      expect(attached.status).toBe(DONE.attach);
      const { operationId } = attachment;
      const parent = await ctx.runQuery(refs.queries.loadAuthorizedOperation, {
        operationId,
      });
      const receipt = await ctx.runQuery(
        refs.queries.readProviderAcknowledgement,
        { operationId },
      );
      operation = await create(
        ctx,
        await prepareRenewalConfigurationOperation({
          attachment: {
            operationId,
            recordJSON: parent.recordJSON,
            attemptId: parent.activeAttempt.attemptId,
            sourcePayloadId: parent.activeAttempt.payloadId,
            receiptJSON: receipt.receiptJSON,
          },
          authorization,
          logicalOperationId: `${approval}:configure`,
          configureKey: `${approval}:configure`,
          firstDispatchedAt: seconds(),
        }),
      );
      return client.configureRenewalSchedule(ctx, operation);
    }),
    status: action((ctx) =>
      ctx.runQuery(refs.queries.readOperationStatus, {
        operationId: operation.operationId,
      }),
    ),
    replay: action((ctx) => sdk().replayRenewalOperation(ctx, operation)),
  };
  const t = convexTest(exampleSchema, {
    ...exampleModules,
    "./convex/replaySandbox.ts": async () => host,
  });
  t.registerComponent("betterStripe", schema, modules);
  const caller = t.withIdentity({
    subject: approval,
    issuer: "https://sandbox.invalid",
    tokenIdentifier: `sandbox|${approval}`,
  });
  return {
    original: () => caller.action(ref("original"), {}),
    status: () => caller.action(ref("status"), {}),
    replay: () => caller.action(ref("replay"), {}),
  };
}

/** The original attempt and what a restarted host reads about it. */
export async function runOriginal(scenario, stage, attempt) {
  const result = await scenario.original();
  const retained = await scenario.status();
  expect(retained).toMatchObject({ stage, replay: { used: false } });
  if (attempt === "acknowledged") {
    expect(result.status).toBe(DONE[stage]);
    expect(retained.status).toBe("acknowledged");
  } else if (attempt === "refused") {
    expect(result).toMatchObject({
      status: "unknown",
      reason: "provider_refused",
    });
    expect(retained).toMatchObject({
      status: "refused",
      refusal: { statusCode: 400, type: "StripeInvalidRequestError" },
    });
  } else {
    expect(result.status).toBe("unknown");
    expect(retained).toMatchObject({ status: "unknown", refusal: null });
  }
  return retained;
}

/** One authorized replay, a second call, and every write Stripe was sent. */
export async function runReplay(scenario, stage, attempt, writes) {
  const lost = attempt === "applied" || attempt === "unreceived";
  const result = await scenario.replay();
  expect(result).toMatchObject({
    status: attempt === "refused" ? "refused" : DONE[stage],
    replayed: lost,
  });
  expect(await scenario.status()).toMatchObject({
    status: attempt === "refused" ? "refused" : "acknowledged",
    replay: { used: lost },
  });
  expect(await scenario.replay()).toMatchObject({ replayed: false });
  const sent = writes();
  expect(sent).toHaveLength(lost ? 2 : 1);
  expect(sent[0].key).toBeTruthy();
  if (!lost) return;
  const identity = ({ method, path, key, version, body }) => ({
    method,
    path,
    key,
    version,
    body,
  });
  expect(identity(sent[1])).toEqual(identity(sent[0]));
  // Stripe itself says whether it answered from the original request.
  expect(sent[1].replayedByStripe).toBe(attempt === "applied");
}

/** The attachment before a configure scenario is setup, not the stage's write. */
export function stageWrites({ stage, exchanges }) {
  return exchanges.filter(
    ({ method, path }) =>
      method === "POST" &&
      (path === "/v1/subscription_schedules") === (stage === "attach"),
  );
}
