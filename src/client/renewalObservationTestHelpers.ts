import {
  makeFunctionReference,
  queryGeneric,
  type RegisteredQuery,
} from "convex/server";
import { v } from "convex/values";
import { vi } from "vitest";
import {
  nativePlanForPrice,
  price,
} from "../../tests/renewalObservation/native-fixture.js";
import { components } from "../../example/convex/_generated/api.js";
import { BetterStripe, prepareRenewalConfigurationOperation } from "./node.js";
import { attachmentFixture } from "./renewalAttachmentTestHelpers.js";
import type { ConfigureRenewalScheduleOptions } from "./renewalConfigurationTypes.js";
import type {
  ObserveRenewalPriceReplacementOptions,
  ReadRenewalWitnessOptions,
  RenewalWitnessScope,
} from "./renewalObservationTypes.js";

type Data = Record<string, any>;
type Fixture = Parameters<Parameters<typeof attachmentFixture>[0]>[0];
export const utc = (iso: string) => Date.parse(iso) / 1000;
export const viewer = {
  subject: "viewer",
  issuer: "https://host.test",
  tokenIdentifier: "https://host.test|viewer",
};
export type Terms = {
  interval: "week" | "month" | "year";
  start: number;
  /** Paid period end and target start. */
  boundary: number;
  /** Provider-computed end of the first target period. */
  targetEnd: number;
};
export const monthly: Terms = {
  interval: "month",
  start: utc("2026-01-15T00:00:00Z"),
  boundary: utc("2026-02-15T00:00:00Z"),
  targetEnd: utc("2026-03-15T00:00:00Z"),
};
type Options = {
  terms?: Terms;
  /** Applied to the original subscription before attachment. */
  subscription?: (subscription: Data) => void;
  /** Applied to the schedule Stripe returns for the attachment. */
  schedule?: (schedule: Data) => void;
  identity?: typeof viewer;
};
const grantOf = (host: Data) => ({
  tokenIdentifier: host.tokenIdentifier,
  authorizationId: "observer-policy",
  authorizationRevision: host.revision,
  // A stored expiry. A sliding one would differ between the SDK's checks.
  expiresAtMs: utc("2030-01-01T00:00:00Z") * 1000,
});

/**
 * Drives the public Node client only. No registry, actor or journal is replaced;
 * `fetch` is the provider and `host` is the application's authorization policy.
 */
export async function observationFixture(
  work: (h: Awaited<ReturnType<typeof harness>>) => Promise<void>,
  options: Options = {},
  extraHost: Record<string, RegisteredQuery<"public", any, any>> = {},
) {
  const terms = options.terms ?? monthly;
  const provider: Data = { live: false, failures: {}, invoices: {} };
  const host: Data = {
    tokenIdentifier: viewer.tokenIdentifier,
    revision: 1,
    invoiceRevision: 1,
    scope: null,
    invoices: true,
    retain: true,
    witness: null,
    calls: [] as string[],
    onCall: null as null | ((name: string) => void),
  };
  const query = (name: string, reply: (args: Data) => unknown) =>
    queryGeneric({
      args: v.any(),
      handler: async (ctx, args: Data) => {
        host.calls.push(name);
        host.onCall?.(name);
        const caller = await ctx.auth.getUserIdentity();
        if (caller?.tokenIdentifier !== viewer.tokenIdentifier) return null;
        return reply(args);
      },
    });
  await attachmentFixture(
    async (fixture) => work(await harness(fixture, provider, host, terms)),
    {
      configure: true,
      identity: options.identity ?? viewer,
      source(source) {
        const { preparation } = source.attachRequest;
        const subscription = preparation.subscription as Data;
        const item = subscription.items.data[0];
        const set = (target: Data, fields: Data) =>
          Object.assign(target, fields);
        set(preparation.expected as Data, {
          periodStart: terms.start,
          periodEnd: terms.boundary,
        });
        set(item, {
          current_period_start: terms.start,
          current_period_end: terms.boundary,
        });
        subscription.billing_cycle_anchor = terms.start;
        item.price = price(
          "price_original",
          "custom-original",
          terms.interval,
          1,
        );
        item.plan = nativePlanForPrice(item.price);
        preparation.targetPrice = price(
          "price_target",
          "custom-target",
          terms.interval,
          1,
        ) as unknown as typeof preparation.targetPrice;
        subscription.latest_invoice = "in_original";
        source.attachRequest.firstDispatchedAt = terms.start + 1;
        options.subscription?.(subscription);
        source.originalBundle.wireSubscription = structuredClone(
          preparation.subscription,
        );
        source.originalBundle.wireTargetPrice = structuredClone(
          preparation.targetPrice,
        );
      },
      schedule(schedule) {
        const period = { start_date: terms.start, end_date: terms.boundary };
        Object.assign(schedule.current_phase, period);
        Object.assign(schedule.phases[0], period);
        schedule.created = terms.start + 1;
        options.schedule?.(schedule);
        provider.attached = structuredClone(schedule);
        const target = structuredClone(schedule.phases[0]);
        Object.assign(target, {
          start_date: terms.boundary,
          end_date: terms.targetEnd,
          billing_cycle_anchor: "automatic",
          proration_behavior: "none",
        });
        Object.assign(target.items[0], {
          price: "price_target",
          plan: "price_target",
        });
        provider.configured = structuredClone(schedule);
        provider.configured.phases.push(target);
      },
      respond({ method, url }) {
        const path = url.pathname;
        const replaced = provider.reply?.({ method, path });
        if (replaced !== undefined) return replaced;
        if (method === "POST")
          return path === "/v1/subscription_schedules"
            ? undefined
            : provider.configured;
        if (!provider.live) return undefined;
        if (provider.failures[path])
          return new Response(
            JSON.stringify({
              error: { type: "api_error", message: "private detail" },
            }),
            {
              status: provider.failures[path],
              headers: { "content-type": "application/json" },
            },
          );
        if (path.startsWith("/v1/subscription_schedules/"))
          return provider.schedule;
        if (path.startsWith("/v1/subscriptions/")) return provider.subscription;
        return provider.invoices[path];
      },
      host: {
        ...extraHost,
        observe: query("observe", (args) =>
          host.scope
            ? { ...args, ...grantOf(host), providerScope: host.scope }
            : null,
        ),
        invoices: query("invoices", (args) =>
          host.invoices
            ? {
                ...args,
                ...grantOf(host),
                authorizationRevision: host.invoiceRevision,
              }
            : null,
        ),
        retain: query("retain", (args) =>
          host.retain ? { ...args, ...grantOf(host) } : null,
        ),
        witness: query("witness", ({ capability }) =>
          host.witness
            ? { capability, ...host.witness, ...grantOf(host) }
            : null,
        ),
      },
    },
  );
}

const hostQuery = <T>(name: string) =>
  makeFunctionReference<"query">(`attachmentHost:${name}`) as unknown as T;

async function harness(
  fixture: Fixture,
  provider: Data,
  host: Data,
  terms: Terms,
) {
  const { client, ctx, options, record, calls } = fixture;
  const refs = components.betterStripe.renewalOperations;
  const scope = {
    mode: "platform",
    stripeAccount: null,
    livemode: false,
    customerAccountId: "acct_buyer",
    subscriptionId: "sub_original",
    scheduleId: null as string | null,
  };
  host.scope = scope;
  const original = record.originalBundle.wireSubscription;
  provider.subscription = structuredClone(original);
  const observation = {
    attachmentOperationId: options.operationId,
    componentScope: "primary",
    observationQuery:
      hostQuery<ObserveRenewalPriceReplacementOptions["observationQuery"]>(
        "observe",
      ),
    invoiceQuery:
      hostQuery<ObserveRenewalPriceReplacementOptions["invoiceQuery"]>(
        "invoices",
      ),
  };
  const retentionQuery =
    hostQuery<
      NonNullable<
        ObserveRenewalPriceReplacementOptions["retainWitness"]
      >["retentionQuery"]
    >("retain");
  let configurationOperationId: string | undefined;
  // A separate SDK instance: observation never depends on live attachment custody.
  const reader = new BetterStripe(components.betterStripe, {
    STRIPE_SECRET_KEY: "sk_test_public_observer",
  });
  const prepareConfigure = async () => {
    const operationId = options.operationId;
    const parent = await ctx.runQuery(refs.queries.loadAuthorizedOperation, {
      operationId,
    });
    const ack = await ctx.runQuery(refs.queries.readProviderAcknowledgement, {
      operationId,
    });
    const prepared = await prepareRenewalConfigurationOperation({
      attachment: {
        operationId,
        recordJSON: parent!.recordJSON,
        attemptId: parent!.activeAttempt!.attemptId,
        sourcePayloadId: parent!.activeAttempt!.payloadId,
        receiptJSON: ack!.receiptJSON,
      },
      authorization: { scope: "test-host", id: "consent", revision: 1 },
      logicalOperationId: "configure-observed",
      configureKey: "configure:observed",
      firstDispatchedAt: Math.floor(Date.now() / 1000),
    });
    const created = await ctx.runMutation(
      refs.mutations.createAuthorizedOperation,
      prepared.createArgs,
    );
    if (created.status !== "created") throw Error("fixture conflict");
    configurationOperationId = created.operationId;
    return {
      operationId: created.operationId,
      requestBinding: prepared.requestBinding,
      authorizationQuery:
        options.authorizationQuery as unknown as ConfigureRenewalScheduleOptions["authorizationQuery"],
    };
  };
  const observe = (
    overrides: Partial<ObserveRenewalPriceReplacementOptions> = {},
    sdk: BetterStripe = reader,
  ) =>
    sdk.observeRenewalPriceReplacement(ctx, {
      ...observation,
      ...(configurationOperationId ? { configurationOperationId } : {}),
      ...overrides,
    });
  return {
    ...fixture,
    provider,
    host,
    scope,
    terms,
    get configurationOperationId() {
      return configurationOperationId;
    },
    at(seconds: number) {
      vi.spyOn(Date, "now").mockReturnValue(seconds * 1000);
    },
    async attach() {
      const result = await client.attachRenewalSchedule(ctx, options);
      if (result.status !== "attached_incomplete")
        throw Error(`fixture attachment ${result.status}`);
      provider.live = true;
      provider.schedule = structuredClone(provider.attached);
      provider.subscription.schedule = provider.attached.id;
      scope.scheduleId = provider.attached.id;
    },
    prepareConfigure,
    async configure() {
      const result = await client.configureRenewalSchedule(
        ctx,
        await prepareConfigure(),
      );
      if (result.status !== "configure_acknowledged")
        throw Error(`fixture configuration ${JSON.stringify(result)}`);
      provider.schedule = structuredClone(provider.configured);
    },
    /** Move only provider material across the boundary, never the clock. */
    renew() {
      const { boundary: start, targetEnd: end } = terms;
      provider.schedule.current_phase = { start_date: start, end_date: end };
      const target = structuredClone(
        record.attachRequest.preparation.targetPrice,
      );
      const subscription = provider.subscription;
      Object.assign(subscription.items.data[0], {
        id: "si_successor",
        price: target,
        plan: nativePlanForPrice(target),
        current_period_start: start,
        current_period_end: end,
      });
      subscription.latest_invoice = "in_current";
      for (const [id, sub] of [
        ["in_original", original],
        ["in_current", subscription],
      ] as const)
        Object.assign(provider.invoices, invoiceReads(id, sub));
    },
    observe,
    retain: (witnessId = "witness-one") =>
      observe({ retainWitness: { witnessId, retentionQuery } }),
    /** The host stores what retention returned, then vouches for exactly that. */
    grantWitness(retained: {
      scope: RenewalWitnessScope;
      witnessRowId: string;
      payloadBinding: string;
    }) {
      const { scope: witnessScope, witnessRowId, payloadBinding } = retained;
      host.witness = { scope: witnessScope, witnessRowId, payloadBinding };
    },
    readWitness(witnessId = "witness-one") {
      return reader.readRenewalWitness(ctx, {
        attachmentOperationId: options.operationId,
        configurationOperationId: configurationOperationId!,
        componentScope: "primary",
        witnessId,
        observationQuery: observation.observationQuery,
        witnessQuery:
          hostQuery<ReadRenewalWitnessOptions["witnessQuery"]>("witness"),
      });
    },
    posts: () => calls.filter((call) => call.method === "POST").length,
  };
}

function invoiceReads(id: string, subscription: Data) {
  const item = subscription.items.data[0],
    { price } = item;
  return {
    [`/v1/invoices/${id}`]: {
      id,
      object: "invoice",
      customer: "cus_buyer",
      customer_account: "acct_buyer",
      livemode: false,
      currency: "usd",
      status: "open",
      billing_reason: "subscription_cycle",
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: subscription.id },
      },
    },
    [`/v1/invoices/${id}/lines`]: {
      object: "list",
      url: `/v1/invoices/${id}/lines`,
      has_more: false,
      data: [
        {
          id: id.replace("in_", "il_"),
          object: "line_item",
          invoice: id,
          livemode: false,
          currency: price.currency,
          parent: {
            type: "subscription_item_details",
            invoice_item_details: null,
            subscription_item_details: {
              subscription: subscription.id,
              subscription_item: item.id,
              proration: false,
            },
          },
          pricing: {
            type: "price_details",
            price_details: { price: price.id, product: price.product },
            unit_amount_decimal: price.unit_amount_decimal,
          },
          period: {
            start: item.current_period_start,
            end: item.current_period_end,
          },
          quantity: item.quantity,
          quantity_decimal: String(item.quantity),
        },
      ],
    },
  };
}
