import { expect, it } from "vitest";
import { describeRenewal, type RenewalChange } from "./renewal-change";

const price = {
  priceId: "price_a",
  label: "Starter",
  unitAmount: 1000,
  currency: "usd",
  interval: "month",
  intervalCount: 1,
};
const reviewed: RenewalChange = {
  changeId: "change" as RenewalChange["changeId"],
  subscriptionId: "sub_a",
  terms: {
    reviewedAt: 1,
    periodEnd: 2,
    quantity: 1,
    current: price,
    target: price,
  },
  approval: { withdrawn: false, expiresAtMs: 3 },
  schedulingStartedAt: 1,
  refusal: null,
  attachment: null,
  configuration: null,
  observation: null,
};
const done = (status: string) =>
  ({ outcome: { status, reason: null } }) as RenewalChange["attachment"];
const seen = (status: string) =>
  ({ status, reason: null, checkedAt: 1 }) as RenewalChange["observation"];

it.each<[string, Partial<RenewalChange>, string, boolean]>([
  ["unreviewed", { terms: null }, "Not reviewed", true],
  [
    "reviewed",
    { approval: null, schedulingStartedAt: null },
    "Current terms",
    true,
  ],
  ["approved", { schedulingStartedAt: null }, "Approved", true],
  ["scheduling", {}, "Scheduling", false],
  ["refused early", { refusal: "changed" }, "Refused", true],
  ["refused attach", { attachment: done("not_dispatched") }, "Refused", true],
  [
    "attached",
    { attachment: done("attached_incomplete") },
    "Attached, not complete",
    false,
  ],
  [
    "configuration refused",
    {
      attachment: done("attached_incomplete"),
      configuration: done("not_dispatched"),
    },
    "Attached, not complete",
    false,
  ],
  [
    "acknowledged only",
    {
      attachment: done("attached_incomplete"),
      configuration: done("configure_acknowledged"),
    },
    "Accepted by Stripe",
    false,
  ],
  ["lost attach", { attachment: done("unknown") }, "Unknown", false],
  ["attach timeout", { attachment: done("timeout") }, "Unknown", false],
  [
    "lost configure",
    {
      attachment: done("attached_incomplete"),
      configuration: done("unknown"),
    },
    "Unknown",
    false,
  ],
  ["seen none", { observation: seen("none") }, "Not scheduled", false],
  ["seen pending", { observation: seen("pending") }, "Scheduled", false],
  ["seen effective", { observation: seen("effective") }, "Effective", false],
  ["seen conflict", { observation: seen("conflict") }, "Conflict", false],
  ["seen refused", { observation: seen("refused") }, "Check refused", false],
])("describes %s", (_, change, label, mayReview) => {
  const state = describeRenewal({ ...reviewed, ...change });
  expect(state).toMatchObject({ label, mayReview });
  expect(state.billing).toBe(label === "Effective" ? "target" : "current");
});
