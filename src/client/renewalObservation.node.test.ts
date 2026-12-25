import { afterEach, describe, expect, it, vi } from "vitest";
import { components } from "../../example/convex/_generated/api.js";
import { BetterStripe } from "./node.js";
import {
  monthly,
  observationFixture,
  utc,
  viewer,
  type Terms,
} from "./renewalObservationTestHelpers.js";

// Each configured case runs the real attach and configure journals.
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
type Harness = Parameters<Parameters<typeof observationFixture>[0]>[0];
const identities = (h: Harness, scheduleId: string | null) => ({
  attachmentOperationId: h.options.operationId,
  subscriptionId: "sub_original",
  scheduleId,
  originalPriceId: "price_original",
  targetPriceId: "price_target",
  effectivePeriodBoundary: h.terms.boundary,
});

describe("provider-confirmed states", () => {
  it("reports each state in turn and writes nothing", async () => {
    await observationFixture(async (h) => {
      expect(await h.observe()).toMatchObject({
        status: "none",
        configurationOperationId: null,
        ...identities(h, null),
      });
      expect(h.posts()).toBe(0);

      await h.attach();
      expect(await h.observe()).toMatchObject({
        status: "attached_incomplete",
        ...identities(h, "sub_sched_owned"),
      });

      await h.configure();
      const writes = h.posts();
      expect(await h.observe()).toMatchObject({
        status: "pending",
        configurationOperationId: h.configurationOperationId,
        ...identities(h, "sub_sched_owned"),
      });

      h.renew();
      h.at(h.terms.boundary + 60);
      expect(await h.observe()).toEqual({
        status: "effective",
        configurationOperationId: h.configurationOperationId,
        ...identities(h, "sub_sched_owned"),
        observedAt: h.terms.boundary + 60,
        observedItemId: "si_successor",
        nativePeriod: { start: h.terms.boundary, end: h.terms.targetEnd },
      });
      expect(h.posts()).toBe(writes);
    });
  });

  it("keeps attached_incomplete for a stored but unattempted configuration", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.prepareConfigure();
      expect((await h.observe()).status).toBe("attached_incomplete");
    });
  });

  it("follows provider material, not the clock", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.at(h.terms.targetEnd + 86_400);
      expect((await h.observe()).status).toBe("pending");
      h.at(h.terms.start + 60);
      h.renew();
      expect((await h.observe()).status).toBe("effective");
    });
  });

  it("does not call a target price effective without its renewal invoice", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.renew();
      h.provider.subscription.latest_invoice = "in_original";
      expect(await h.observe()).toMatchObject({
        status: "unknown",
        reason: "renewal_invoice_not_correlated",
      });
    });
  });

  it("does not guess when an attempted configuration is not named", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      const result = await h.observe({ configurationOperationId: undefined });
      expect(["unknown", "conflict"]).toContain(result.status);
      expect(result).toMatchObject({ configurationOperationId: null });
    });
  });

  it("leaves terminal schedules unknown and exposes their status", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      const configured = h.provider.schedule;
      for (const status of ["canceled", "released", "completed"]) {
        h.provider.schedule = {
          ...configured,
          status,
          current_phase: null,
          [`${status}_at`]: h.terms.boundary - 10,
        };
        expect(await h.observe()).toMatchObject({
          status: "unknown",
          reason: `schedule_${status}`,
          scheduleStatus: status,
        });
      }
    });
  });

  it("never adopts a schedule it has no receipt for", async () => {
    await observationFixture(async (h) => {
      h.provider.live = true;
      h.provider.subscription.schedule = "sub_sched_foreign";
      expect(await h.observe()).toMatchObject({
        status: "unknown",
        reason: "unacknowledged_schedule",
        scheduleId: null,
      });
      expect(h.calls.map((call) => call.path)).toEqual([
        "/v1/subscriptions/sub_original",
      ]);
    });
  });

  it.each([
    ["status", "canceled", "unknown", "subscription_not_active"],
    ["status", "past_due", "unknown", "subscription_not_active"],
    ["status", "paused", "unknown", "subscription_not_active"],
    ["status", "trialing", "unknown", "subscription_not_active"],
    [
      "customer",
      {
        id: "cus_buyer",
        object: "customer",
        livemode: false,
        deleted: true,
      },
      "conflict",
      "provider_identity_conflict",
    ],
    ["customer", "cus_other", "conflict", "provider_identity_conflict"],
    [
      "items",
      { has_more: true, data: [] },
      "unknown",
      "unsupported_provider_material",
    ],
  ])(
    "does not report none when %s is %j",
    async (key, value, status, reason) => {
      await observationFixture(async (h) => {
        h.provider.live = true;
        h.provider.subscription[key] = value;
        expect(await h.observe()).toMatchObject({ status, reason });
      });
    },
  );

  it("does not report none once the original item bills another price", async () => {
    await observationFixture(async (h) => {
      h.provider.live = true;
      h.provider.subscription.items.data[0].price.id = "price_other";
      expect(await h.observe()).toMatchObject({
        status: "conflict",
        reason: "original_item_changed",
      });
    });
  });

  it("does not report none for a later paid period", async () => {
    await observationFixture(async (h) => {
      h.provider.live = true;
      Object.assign(h.provider.subscription.items.data[0], {
        current_period_start: h.terms.boundary,
        current_period_end: h.terms.targetEnd,
      });
      expect(await h.observe()).toMatchObject({
        status: "unknown",
        reason: "original_period_changed",
      });
    });
  });

  it("reports a failed read once, without its message", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      const before = h.calls.length;
      h.provider.failures["/v1/subscription_schedules/sub_sched_owned"] = 500;
      const result = await h.observe();
      expect(result).toMatchObject({
        status: "unknown",
        reason: "provider_read_failed",
        diagnostics: { statusCode: 500 },
      });
      expect(JSON.stringify(result)).not.toContain("private detail");
      expect(h.calls).toHaveLength(before + 1);
    });
  });
});

describe("host authorization", () => {
  it.each([
    ["no grant", () => ({ scope: null }), "not_authorized"],
    [
      "another caller's grant",
      () => ({ tokenIdentifier: "https://host.test|other" }),
      "not_authorized",
    ],
    ...(["customerAccountId", "subscriptionId", "scheduleId"] as const).map(
      (key) =>
        [
          `a foreign ${key}`,
          (h: Harness) => ({ scope: { ...h.scope, [key]: "foreign" } }),
          "authorization_scope_mismatch",
        ] as const,
    ),
    [
      "a scope from before attachment",
      (h: Harness) => ({ scope: { ...h.scope, scheduleId: null } }),
      "authorization_scope_mismatch",
    ],
  ] as const)(
    "refuses %s before any provider read",
    async (_, change, reason) => {
      await observationFixture(async (h) => {
        await h.attach();
        const before = h.calls.length;
        Object.assign(h.host, change(h));
        expect(await h.observe()).toEqual({
          status: "refused",
          attachmentOperationId: h.options.operationId,
          reason,
        });
        expect(h.calls).toHaveLength(before);
      });
    },
  );

  it("refuses a stale grant revision between provider reads", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      const before = h.calls.length;
      h.host.onCall = () => {
        if (h.calls.length === before + 1) h.host.revision = 2;
      };
      expect(await h.observe()).toMatchObject({
        status: "refused",
        reason: "authorization_changed",
      });
      expect(h.calls).toHaveLength(before + 1);
    });
  });

  it("refuses a caller the host does not recognize", async () => {
    await observationFixture(
      async (h) => {
        expect(await h.observe()).toMatchObject({
          status: "refused",
          reason: "not_authorized",
        });
      },
      { identity: { ...viewer, tokenIdentifier: "https://host.test|other" } },
    );
  });

  it("refuses the renewal invoices independently", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.renew();
      h.host.invoices = false;
      expect(await h.observe()).toMatchObject({
        status: "refused",
        reason: "not_authorized",
      });
      expect(h.calls.some((call) => call.path.includes("/invoices/"))).toBe(
        false,
      );
    });
  });

  it("refuses a stale invoice grant revision", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.renew();
      let asked = 0;
      h.host.onCall = (name: string) => {
        if (name === "invoices" && ++asked === 2) h.host.invoiceRevision = 2;
      };
      expect(await h.observe()).toMatchObject({
        status: "refused",
        reason: "authorization_changed",
      });
    });
  });

  it("refuses live keys and invalid options before the host is asked", async () => {
    await observationFixture(async (h) => {
      const live = new BetterStripe(components.betterStripe, {
        STRIPE_SECRET_KEY: "sk_live_public_observer",
      });
      expect(await h.observe({}, live)).toMatchObject({
        status: "refused",
        reason: "test_mode_key_required",
      });
      await expect(
        h.observe({ configurationOperationId: h.options.operationId }),
      ).rejects.toThrow("INVALID_RENEWAL_OBSERVATION_OPTIONS");
      expect(h.host.calls).toEqual([]);
    });
  });
});

describe("historical witness", () => {
  it("reads a past effective observation after live drift, without Stripe", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.renew();
      h.at(h.terms.boundary + 60);
      const observed = await h.retain();
      if (!("witness" in observed) || observed.witness?.status !== "retained")
        throw Error(JSON.stringify(observed));
      h.grantWitness(observed.witness);
      h.provider.schedule.status = "canceled";
      h.provider.subscription.status = "canceled";
      h.at(h.terms.targetEnd + 86_400);
      const before = h.calls.length;
      expect(await h.readWitness()).toEqual({
        status: "retained",
        observedStatus: "effective",
        ...identities(h, "sub_sched_owned"),
        configurationOperationId: h.configurationOperationId,
        observedAt: h.terms.boundary + 60,
        witnessId: "witness-one",
        witnessRowId: observed.witness.witnessRowId,
        payloadBinding: observed.witness.payloadBinding,
        observedItemId: "si_successor",
        nativePeriod: { start: h.terms.boundary, end: h.terms.targetEnd },
      });
      expect(h.calls).toHaveLength(before);
      expect((await h.observe()).status).not.toBe("effective");
    });
  });

  it("retains nothing before the replacement is effective", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      expect(await h.retain()).toMatchObject({
        status: "pending",
        witness: { status: "not_retained", reason: "not_effective" },
      });
      expect(h.host.calls).not.toContain("retain");
    });
  });

  it("says why an effective result without a configuration attempt is not retained", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.prepareConfigure();
      h.provider.schedule = structuredClone(h.provider.configured);
      h.renew();
      expect(await h.retain()).toMatchObject({
        status: "effective",
        witness: {
          status: "not_retained",
          reason: "configuration_not_attempted",
        },
      });
    });
  });

  it("needs its own retention and read grants for the exact witness", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.renew();
      h.host.retain = false;
      expect(await h.retain()).toMatchObject({
        status: "refused",
        reason: "not_authorized",
      });
      h.host.retain = true;
      const observed = await h.retain();
      if (!("witness" in observed) || observed.witness?.status !== "retained")
        throw Error(JSON.stringify(observed));
      expect(await h.readWitness()).toMatchObject({ status: "refused" });
      h.grantWitness({ ...observed.witness, witnessRowId: "foreign" });
      expect((await h.readWitness()).status).not.toBe("retained");
      h.grantWitness(observed.witness);
      expect(await h.readWitness("witness-two")).toMatchObject({
        status: "refused",
      });
      expect((await h.readWitness()).status).toBe("retained");
    });
  });
});

describe("calendar boundaries", () => {
  const boundaries: [string, Terms][] = [
    [
      "month into short February",
      {
        interval: "month",
        start: utc("2026-01-28T23:59:59Z"),
        boundary: utc("2026-02-28T23:59:59Z"),
        targetEnd: utc("2026-03-28T23:59:59Z"),
      },
    ],
    [
      "month across leap day",
      {
        interval: "month",
        start: utc("2028-01-28T00:00:00Z"),
        boundary: utc("2028-02-28T00:00:00Z"),
        targetEnd: utc("2028-03-28T00:00:00Z"),
      },
    ],
    [
      "month across year end",
      {
        interval: "month",
        start: utc("2026-11-15T12:00:00Z"),
        boundary: utc("2026-12-15T12:00:00Z"),
        targetEnd: utc("2027-01-15T12:00:00Z"),
      },
    ],
    [
      "year across leap day",
      {
        interval: "year",
        start: utc("2026-03-01T00:00:00Z"),
        boundary: utc("2027-03-01T00:00:00Z"),
        targetEnd: utc("2028-03-01T00:00:00Z"),
      },
    ],
    [
      "week",
      {
        interval: "week",
        start: utc("2026-10-22T00:00:00Z"),
        boundary: utc("2026-10-29T00:00:00Z"),
        targetEnd: utc("2026-11-05T00:00:00Z"),
      },
    ],
  ];
  it.each(boundaries)("observes a %s boundary exactly", async (_, terms) => {
    await observationFixture(
      async (h) => {
        await h.attach();
        await h.configure();
        expect(await h.observe()).toMatchObject({
          status: "pending",
          effectivePeriodBoundary: terms.boundary,
        });
        h.renew();
        expect(await h.observe()).toMatchObject({
          status: "effective",
          nativePeriod: { start: terms.boundary, end: terms.targetEnd },
        });
      },
      { terms },
    );
  });

  it("does not confirm a period one second off the boundary", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.renew();
      const item = h.provider.subscription.items.data[0];
      for (const offset of [-1, 1]) {
        item.current_period_start = h.terms.boundary + offset;
        expect(["unknown", "conflict"]).toContain((await h.observe()).status);
      }
      item.current_period_start = h.terms.boundary;
      expect((await h.observe()).status).toBe("effective");
    });
  });

  it("does not confirm an acknowledged end that is not one calendar period", async () => {
    await observationFixture(
      async (h) => {
        await h.attach();
        await h.configure();
        expect(await h.observe()).toMatchObject({ status: "unknown" });
      },
      { terms: { ...monthly, targetEnd: monthly.targetEnd + 86_400 } },
    );
  });

  it("does not confirm a target end that differs from the acknowledged end", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      h.provider.schedule.phases[1].end_date += 86_400;
      expect(await h.observe()).toMatchObject({
        status: "conflict",
        reason: "material_mismatch",
      });
    });
  });

  it("has no month-end anchors to observe: attachment refuses them", async () => {
    const terms = {
      ...monthly,
      start: utc("2026-01-31T00:00:00Z"),
      boundary: utc("2026-02-28T00:00:00Z"),
    };
    await expect(observationFixture(async () => {}, { terms })).rejects.toThrow(
      "UNSUPPORTED_RENEWAL_ATTACHMENT_PROFILE",
    );
  });
});

describe("inherited settings", () => {
  const inherited = {
    subscription(subscription: Record<string, any>) {
      Object.assign(subscription, {
        managed_payments: { enabled: false },
        trial_start: null,
        trial_end: null,
        trial_settings: {
          end_behavior: {
            billing_cycle_anchor: "now",
            missing_payment_method: "create_invoice",
          },
        },
      });
    },
    schedule(schedule: Record<string, any>) {
      schedule.default_settings.default_source = null;
    },
  };
  it("carries inherited defaults through every attached state", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      expect((await h.observe()).status).toBe("attached_incomplete");
      await h.configure();
      expect((await h.observe()).status).toBe("pending");
      h.renew();
      expect((await h.observe()).status).toBe("effective");
    }, inherited);
  });

  it("reports a changed inherited setting as a conflict", async () => {
    await observationFixture(async (h) => {
      await h.attach();
      await h.configure();
      const { schedule, subscription } = h.provider;
      const drifts: ((provider: Harness["provider"]) => void)[] = [
        (provider) => {
          provider.schedule.default_settings.collection_method = "send_invoice";
        },
        (provider) => {
          provider.schedule.phases[1].collection_method = "send_invoice";
        },
        (provider) => {
          provider.subscription.description = "changed";
        },
      ];
      for (const drift of drifts) {
        h.provider.schedule = structuredClone(schedule);
        h.provider.subscription = structuredClone(subscription);
        drift(h.provider);
        expect(await h.observe()).toMatchObject({
          status: "conflict",
          reason: "material_mismatch",
        });
      }
    }, inherited);
  });
});
