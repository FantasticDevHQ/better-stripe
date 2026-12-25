import { describe, expect, it } from "vitest";
import { calendarPending } from "./calendarPending.js";

const utc = (iso: string) => Date.parse(iso) / 1000;
type Terms = {
  interval: string;
  count?: number;
  anchor: string;
  boundary: string;
  end: string;
};
const phase = {
  billing_cycle_anchor: "automatic",
  trial: false,
  trial_end: null,
  billing_thresholds: null,
};
function state({ interval, count = 1, anchor, boundary, end }: Terms) {
  const subscription: Record<string, unknown> = {
    billing_cycle_anchor: utc(anchor),
    billing_cycle_anchor_config: null,
    trial_start: null,
    trial_end: null,
    billing_thresholds: null,
    cancel_at: null,
    canceled_at: null,
    cancel_at_period_end: false,
    pending_update: null,
    pause_collection: null,
    items: { data: [{ billing_thresholds: null }] },
  };
  const targetPhase = {
    ...phase,
    start_date: utc(boundary),
    end_date: utc(end),
  };
  const recurring = { interval, interval_count: count, usage_type: "licensed" };
  return {
    desired: {
      profile: { billingMode: "classic", cadence: "same", anchor: "ordinary" },
      payload: {
        phases: [
          phase,
          {
            billing_cycle_anchor: "automatic",
            duration: { interval, interval_count: count },
          },
        ],
      },
    } as Record<string, any>,
    originalSub: subscription,
    sub: { ...subscription },
    expected: { periodStart: utc(anchor), periodEnd: utc(boundary) },
    target: { recurring },
    targetPhase,
    schedule: { end_behavior: "release" },
    phases: [phase, targetPhase],
  };
}
const month: Terms = {
  interval: "month",
  anchor: "2026-01-15T10:30:00Z",
  boundary: "2026-02-15T10:30:00Z",
  end: "2026-03-15T10:30:00Z",
};

describe("same-cadence target duration", () => {
  it.each<[string, Terms]>([
    ["month", month],
    [
      "quarter across year end",
      {
        interval: "month",
        count: 3,
        anchor: "2026-08-28T00:00:00Z",
        boundary: "2026-11-28T00:00:00Z",
        end: "2027-02-28T00:00:00Z",
      },
    ],
    [
      "year across leap day",
      {
        interval: "year",
        anchor: "2026-02-28T00:00:00Z",
        boundary: "2027-02-28T00:00:00Z",
        end: "2028-02-28T00:00:00Z",
      },
    ],
    [
      "week over month end",
      {
        interval: "week",
        count: 2,
        anchor: "2026-01-31T00:00:00Z",
        boundary: "2026-02-14T00:00:00Z",
        end: "2026-02-28T00:00:00Z",
      },
    ],
    [
      "day",
      {
        interval: "day",
        anchor: "2026-01-30T00:00:00Z",
        boundary: "2026-01-31T00:00:00Z",
        end: "2026-02-01T00:00:00Z",
      },
    ],
  ])("proves an exact %s", (_, terms) => {
    expect(calendarPending(state(terms))).toBe(true);
  });

  it.each([-1, 1])("rejects an end %i second off", (offset) => {
    const input = state(month);
    input.targetPhase.end_date += offset;
    expect(() => calendarPending(input)).toThrow(
      "target_phase_duration_mismatch",
    );
  });

  it.each<[string, Partial<Terms>]>([
    ["a boundary off the anchor day", { anchor: "2026-01-14T10:30:00Z" }],
    ["a boundary off the anchor time", { anchor: "2026-01-15T10:30:01Z" }],
    [
      "a month-end boundary",
      {
        anchor: "2026-01-31T00:00:00Z",
        boundary: "2026-03-31T00:00:00Z",
        end: "2026-04-30T00:00:00Z",
      },
    ],
    ["an unknown interval", { interval: "fortnight" }],
    ["an anchor after the boundary", { anchor: "2027-01-15T10:30:00Z" }],
    [
      "a boundary inside a quarterly cycle",
      { count: 3, end: "2026-05-15T10:30:00Z" },
    ],
    [
      "a boundary inside a biennial cycle",
      {
        interval: "year",
        count: 2,
        anchor: "2025-02-15T10:30:00Z",
        end: "2028-02-15T10:30:00Z",
      },
    ],
    [
      "a boundary inside a biweekly cycle",
      {
        interval: "week",
        count: 2,
        anchor: "2026-02-08T10:30:00Z",
        end: "2026-03-01T10:30:00Z",
      },
    ],
  ])("does not prove %s", (_, terms) => {
    expect(calendarPending(state({ ...month, ...terms }))).toBe(false);
  });

  it.each([
    ["changed cadence", { cadence: "changed" }],
    ["flexible billing", { billingMode: "flexible" }],
    ["a calendar-edge anchor", { anchor: "calendar_edge" }],
  ])("does not prove %s", (_, profile) => {
    const input = state(month);
    Object.assign(input.desired.profile, profile);
    expect(calendarPending(input)).toBe(false);
  });

  it.each([
    [{}, true],
    [{ hour: 10, minute: 30, second: 0 }, true],
    [{ day_of_month: 20 }, false],
    [{ month: 6 }, false],
    [{ hour: 0 }, false],
  ])("compares a configured anchor %j with the billing anchor", (part, ok) => {
    const input = state(month);
    const config = {
      day_of_month: 15,
      month: null,
      hour: null,
      minute: null,
      second: null,
      ...part,
    };
    input.originalSub.billing_cycle_anchor_config = config;
    input.sub.billing_cycle_anchor_config = config;
    expect(calendarPending(input)).toBe(ok);
  });

  it("does not prove a period without the anchor config field", () => {
    const input = state(month);
    delete input.sub.billing_cycle_anchor_config;
    expect(calendarPending(input)).toBe(false);
  });

  it.each([
    [NaN, utc(month.anchor)],
    [-1, utc(month.anchor)],
    [utc(month.anchor), utc(month.anchor) - 60],
  ])("does not accept malformed trial times %#", (start, end) => {
    const input = state(month);
    Object.assign(input.sub, { trial_start: start, trial_end: end });
    expect(calendarPending(input)).toBe(false);
  });

  it("accepts only a trial that ended before the paid period", () => {
    const input = state(month);
    const trial = { trial_start: utc("2026-01-01T10:30:00Z") };
    Object.assign(input.sub, trial, { trial_end: utc(month.anchor) });
    expect(calendarPending(input)).toBe(true);
    Object.assign(input.sub, { trial_end: utc(month.anchor) + 1 });
    expect(calendarPending(input)).toBe(false);
  });

  it("does not prove a period that a cancellation can cut short", () => {
    const input = state(month);
    input.sub.cancel_at = utc(month.boundary) + 60;
    expect(calendarPending(input)).toBe(false);
  });
});
