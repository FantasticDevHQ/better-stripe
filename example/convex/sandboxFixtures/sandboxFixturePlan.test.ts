import { throwFinancialOutcome } from "@fantastic.dev/better-stripe";
import { expect, it } from "vitest";
import {
  SANDBOX_DISPUTES,
  SANDBOX_REFUNDS,
  SANDBOX_SALES,
  fixtureKey,
} from "./plan";
it("provides a useful spread of genuine sandbox scenarios across the seller personas", () => {
  expect(SANDBOX_SALES).toHaveLength(36);
  expect(new Set(SANDBOX_SALES.map((sale) => sale.sellerEmail)).size).toBe(2);
  expect(SANDBOX_SALES.filter((sale) => sale.referred).length).toBeGreaterThan(
    10,
  );
  expect(SANDBOX_REFUNDS.length).toBeGreaterThanOrEqual(5);
  expect(SANDBOX_DISPUTES.map((d) => d.outcome)).toEqual(
    expect.arrayContaining(["open", "won", "lost"]),
  );
  expect(
    SANDBOX_DISPUTES.every((d) =>
      d.paymentMethod.startsWith("pm_card_createDispute"),
    ),
  ).toBe(true);
});
it("uses repeatable, account-scoped fixture keys and only Stripe test methods", () => {
  expect(fixtureKey("acct_a", "sale:1")).toBe(fixtureKey("acct_a", "sale:1"));
  expect(fixtureKey("acct_a", "sale:1")).not.toBe(
    fixtureKey("acct_b", "sale:1"),
  );
  expect(new Set(SANDBOX_SALES.map((s) => s.key)).size).toBe(
    SANDBOX_SALES.length,
  );
  expect(
    SANDBOX_SALES.every(
      (s) => s.paymentMethod.startsWith("pm_card_") && s.amount >= 1000,
    ),
  ).toBe(true);
});
it("waits up to five minutes for asynchronous recipient verification without retrying permanent errors", async () => {
  const { shouldRetryFixtureStep } = await import("./plan");
  expect(
    shouldRetryFixtureStep("Test recipient transfers are not ready yet.", 12),
  ).toBe(true);
  expect(
    shouldRetryFixtureStep("Test recipient transfers are not ready yet.", 60),
  ).toBe(false);
  expect(
    shouldRetryFixtureStep("Stripe's test dispute is not ready yet.", 12),
  ).toBe(false);
  expect(shouldRetryFixtureStep("Invalid Stripe API key", 0)).toBe(false);
});
it("waits for a pending payment fee but stops on outcomes that need review", async () => {
  const { shouldRetryFixtureStep } = await import("./plan");
  const failure = (outcome: Parameters<typeof throwFinancialOutcome>[0]) => {
    try {
      throwFinancialOutcome(outcome);
    } catch (error) {
      return error;
    }
  };
  const pending = failure({
    status: "not_ready",
    reason: "fee_pending",
    retryable: true,
  });
  expect(shouldRetryFixtureStep(pending, 0)).toBe(true);
  expect(shouldRetryFixtureStep(pending, 11)).toBe(true);
  expect(shouldRetryFixtureStep(pending, 12)).toBe(false);
  expect(
    shouldRetryFixtureStep(
      failure({ status: "conflict", reason: "scope_busy", retryable: false }),
      0,
    ),
  ).toBe(false);
});
