// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "../_generated/api.js";
import { schema, modules } from "../../test.js";

describe("billing — checkout session mutations and queries", () => {
  it("upsertCheckoutSession + getCheckoutSessionByStripeId", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(api.billing.mutations.upsertCheckoutSession, {
      stripeSessionId: "cs_001",
      userId: "user_020",
      mode: "subscription",
      status: "open",
    });

    const session = await t.query(
      api.billing.queries.getCheckoutSessionByStripeId,
      {
        stripeSessionId: "cs_001",
      },
    );

    expect(session).not.toBeNull();
    expect(session!.mode).toBe("subscription");
    expect(session!.status).toBe("open");
  });
});

describe("billing — checkout session status ordering", () => {
  const base = {
    stripeSessionId: "cs_order",
    userId: "user_order",
    orgId: "org_order",
    mode: "payment" as const,
    metadata: { plan: "pro" },
  };
  const read = (t: ReturnType<typeof convexTest>) =>
    t.query(api.billing.queries.getCheckoutSessionByStripeId, {
      stripeSessionId: "cs_order",
    });

  it.each([
    ["complete", "expired"],
    ["complete", "open"],
    ["expired", "open"],
  ] as const)("keeps a %s row when %s arrives late", async (stored, late) => {
    const t = convexTest(schema, modules);
    const upsert = api.billing.mutations.upsertCheckoutSession;
    await t.mutation(upsert, { ...base, status: stored });
    await t.mutation(upsert, {
      ...base,
      userId: "",
      orgId: "org_other",
      status: late,
      metadata: { plan: "old" },
      currency: "usd",
    });
    // Stored values win; only the missing currency is filled in.
    expect(await read(t)).toMatchObject({
      ...base,
      status: stored,
      currency: "usd",
    });
  });

  it.each([
    ["open", "expired"],
    ["open", "complete"],
    ["expired", "complete"],
  ] as const)("moves an %s row to %s", async (stored, next) => {
    const t = convexTest(schema, modules);
    const upsert = api.billing.mutations.upsertCheckoutSession;
    await t.mutation(upsert, { ...base, status: stored });
    await t.mutation(upsert, {
      stripeSessionId: base.stripeSessionId,
      userId: "",
      mode: base.mode,
      status: next,
    });
    // An unattributed write keeps the known user, organization and metadata.
    expect(await read(t)).toMatchObject({ ...base, status: next });
  });
});

describe("billing — listCheckoutSessionsByUser", () => {
  it("lists sessions for the given user", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(api.billing.mutations.upsertCheckoutSession, {
      stripeSessionId: "cs_u1_a",
      userId: "user_cs_1",
      mode: "subscription",
      status: "complete",
    });

    await t.mutation(api.billing.mutations.upsertCheckoutSession, {
      stripeSessionId: "cs_u1_b",
      userId: "user_cs_1",
      mode: "payment",
      status: "open",
    });

    await t.mutation(api.billing.mutations.upsertCheckoutSession, {
      stripeSessionId: "cs_u2",
      userId: "user_cs_2",
      mode: "subscription",
      status: "open",
    });

    const sessions = await t.query(
      api.billing.queries.listCheckoutSessionsByUser,
      { userId: "user_cs_1" },
    );

    expect(sessions).toHaveLength(2);
  });

  it("filters by status", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(api.billing.mutations.upsertCheckoutSession, {
      stripeSessionId: "cs_filter_open",
      userId: "user_filter",
      mode: "subscription",
      status: "open",
    });

    await t.mutation(api.billing.mutations.upsertCheckoutSession, {
      stripeSessionId: "cs_filter_complete",
      userId: "user_filter",
      mode: "subscription",
      status: "complete",
    });

    const open = await t.query(api.billing.queries.listCheckoutSessionsByUser, {
      userId: "user_filter",
      status: "open",
    });

    expect(open).toHaveLength(1);
    expect(open[0].status).toBe("open");
  });
});
