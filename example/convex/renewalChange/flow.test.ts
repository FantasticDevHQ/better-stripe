// @vitest-environment node
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  modules as componentModules,
  schema as component,
} from "../../../src/test";
import { redirectStripe } from "../../test-fixtures/redirectStripe.mjs";
import { serveRenewalStripe } from "../../test-fixtures/serveRenewalStripe";
import { api, internal } from "../_generated/api";
import { modules, schema } from "../../test";

const issuer = "https://example.test/renewal-example";
const identity = (subject: string) => ({
  issuer,
  subject,
  tokenIdentifier: `${issuer}|${subject}`,
});
const { actions, mutations, queries } = api.renewalChange;
vi.setConfig({ testTimeout: 30_000 });
const cleanup: (() => unknown)[] = [];
beforeEach(() => vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_renewal_example"));
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const work of cleanup.splice(0).reverse()) await work();
});

/** The example's real functions and the real component. Only Stripe is fake. */
async function example(name = "casey") {
  const hooks = { onWrite: null as null | (() => Promise<unknown>) };
  const server = await serveRenewalStripe({
    onWrite: async () => hooks.onWrite?.(),
  });
  cleanup.push(server.close, redirectStripe(server.url));
  const { stripe } = server;
  const owner = stripe.add(name);
  const t = convexTest(schema, modules);
  t.registerComponent("betterStripe", component, componentModules);
  const changeId = await t.mutation(internal.renewalChange.mutations.offer, {
    tokenIdentifier: identity("casey").tokenIdentifier,
    subscriptionId: owner.ids.subscription,
    targetPriceId: owner.prices.target.id,
    targetProductId: owner.prices.target.product,
  });
  const customer = t.withIdentity(identity("casey"));
  const change = async () => (await customer.query(queries.list, {}))[0];
  return {
    t,
    stripe,
    owner,
    hooks,
    customer,
    change,
    changeId,
    review: () => customer.action(actions.review, { changeId }),
    approve: async () =>
      customer.mutation(mutations.approve, {
        changeId,
        reviewedAt: (await change()).terms!.reviewedAt,
      }),
    withdraw: () => customer.mutation(mutations.withdraw, { changeId }),
    schedule: () => customer.action(actions.schedule, { changeId }),
    async check() {
      await customer.action(actions.check, { changeId });
      return (await change()).observation;
    },
  };
}

it("completes a cross-product renewal with exactly two writes", async () => {
  const h = await example();
  await h.review();
  expect((await h.change()).terms).toMatchObject({
    periodEnd: h.owner.boundary,
    current: { label: "Starter", unitAmount: 1000 },
    target: { label: "Pro", unitAmount: 2500 },
  });
  expect(h.owner.prices.original.product).not.toBe(
    h.owner.prices.target.product,
  );
  await h.approve();
  expect(h.owner.writes).toEqual([]);

  await h.schedule();
  expect(await h.change()).toMatchObject({
    attachment: { outcome: { status: "attached_incomplete", reason: null } },
    configuration: {
      outcome: { status: "configure_acknowledged", reason: null },
    },
  });
  expect(await h.check()).toMatchObject({ status: "pending", reason: null });
  expect(h.owner.subscription.items.data[0].price.nickname).toBe("Starter");

  h.stripe.renew("casey");
  expect(await h.check()).toMatchObject({ status: "effective", reason: null });
  expect(h.owner.writes).toHaveLength(2);
  await expect(h.schedule()).rejects.toThrow("Approve the current terms");
  await expect(h.review()).rejects.toThrow("already sent to Stripe");
  expect(h.owner.writes).toHaveLength(2);
});

it("refuses changed terms before any write and allows a new review", async () => {
  const h = await example();
  await h.review();
  await h.approve();
  h.owner.subscription.items.data[0].price = h.owner.prices.target;
  await h.schedule();
  expect(await h.change()).toMatchObject({
    refusal: "terms_changed_or_unsupported",
    attachment: null,
  });
  expect(h.owner.writes).toEqual([]);
  h.owner.subscription.items.data[0].price = h.owner.prices.original;
  await h.review();
  expect(await h.change()).toMatchObject({ refusal: null, approval: null });
});

it("schedules when the random approval ID would look like a card number", async () => {
  const h = await example();
  await h.review();
  // "9681-065735620" is a run of 13 digits to the SDK, which ignores hyphens.
  const random = vi
    .spyOn(crypto, "randomUUID")
    .mockReturnValueOnce("a92866d8-6ffd-42d3-9681-065735620e06");
  await h.approve();
  random.mockRestore();
  await h.schedule();
  expect(await h.change()).toMatchObject({
    refusal: null,
    configuration: { outcome: { status: "configure_acknowledged" } },
  });
});

it("refuses identifiers the SDK will not store, before any write", async () => {
  // Thirteen digits in a row look like a card number to the SDK.
  const h = await example("casey1234567890123");
  await h.review();
  await h.approve();
  await h.schedule();
  expect(await h.change()).toMatchObject({
    refusal: "terms_changed_or_unsupported",
    attachment: null,
  });
  expect(h.owner.writes).toEqual([]);
});

it("stays attached but incomplete when approval is withdrawn mid-flight", async () => {
  const h = await example();
  await h.review();
  await h.approve();
  h.hooks.onWrite = h.withdraw;
  await h.schedule();
  expect(await h.change()).toMatchObject({
    attachment: { outcome: { status: "attached_incomplete" } },
    configuration: {
      outcome: { status: "not_dispatched", reason: "not_authorized" },
    },
  });
  expect(await h.check()).toMatchObject({ status: "attached_incomplete" });
  expect(h.owner.writes).toEqual(["/v1/subscription_schedules"]);
});

it("keeps a lost attach response unknown and never resends or adopts it", async () => {
  const h = await example();
  h.owner.fault = "lose_attach_response";
  await h.review();
  await h.approve();
  await h.schedule();
  expect(await h.change()).toMatchObject({
    attachment: { outcome: { status: "unknown" } },
    configuration: null,
  });
  // Stripe did create the schedule, but no receipt proves it is ours.
  expect(h.owner.schedule).not.toBeNull();
  expect(await h.check()).toMatchObject({
    status: "unknown",
    reason: "unacknowledged_schedule",
  });
  await expect(h.review()).rejects.toThrow("already sent to Stripe");
  await expect(h.schedule()).rejects.toThrow("Approve the current terms");
  expect(h.owner.writes).toHaveLength(1);
});

it("reads a lost configure response as unknown until the renewal proves it", async () => {
  const h = await example();
  h.owner.fault = "lose_configure_response";
  await h.review();
  await h.approve();
  await h.schedule();
  expect((await h.change()).configuration?.outcome?.status).toBe("unknown");
  expect((await h.check())?.status).toBe("unknown");
  h.stripe.renew("casey");
  expect((await h.check())?.status).toBe("effective");
  expect(h.owner.writes).toHaveLength(2);
});

it("hides the change from everyone else", async () => {
  const h = await example();
  await h.review();
  await h.approve();
  const args = { changeId: h.changeId };
  await expect(h.t.query(queries.list, {})).rejects.toThrow("Authentication");
  await expect(h.t.action(actions.schedule, args)).rejects.toThrow(
    "Authentication",
  );
  await h.t.run(async (ctx) => {
    await ctx.db.insert("users", {
      name: "Other",
      email: "other@example.com",
      role: "customer",
      authTokenIdentifier: identity("other").tokenIdentifier,
    });
  });
  const other = h.t.withIdentity(identity("other"));
  expect(await other.query(queries.list, {})).toEqual([]);
  for (const call of [actions.review, actions.schedule, actions.check])
    await expect(other.action(call, args)).rejects.toThrow("not found");
  await expect(other.mutation(mutations.withdraw, args)).rejects.toThrow(
    "not found",
  );
  expect(h.owner.writes).toEqual([]);
});
