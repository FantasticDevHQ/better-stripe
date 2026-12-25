import { array, get, need, object, type O } from "./common.js";
import { noReset, type FuturePeriod } from "./weeklyPending.js";

const DAY = 86_400;
const isTimestamp = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** A configured anchor must name the same instant as the numeric anchor. */
function configuredAnchorAgrees(sub: O) {
  const { billing_cycle_anchor_config: config, billing_cycle_anchor: anchor } =
    sub;
  if (config === null) return true;
  if (config === undefined || !isTimestamp(anchor)) return false;
  const at = new Date(anchor * 1000),
    fields = object(config);
  return (
    fields.day_of_month === at.getUTCDate() &&
    (
      [
        ["month", at.getUTCMonth() + 1],
        ["hour", at.getUTCHours()],
        ["minute", at.getUTCMinutes()],
        ["second", at.getUTCSeconds()],
      ] as const
    ).every(([key, value]) => fields[key] === null || fields[key] === value)
  );
}
/** Exact UTC calendar addition. Days 29-31 depend on month length: no result. */
function calendarEnd(
  start: number,
  anchor: unknown,
  interval: unknown,
  count: number,
) {
  // The provider derives period ends from the anchor, so the boundary must be a
  // whole number of billing cycles after it.
  if (!isTimestamp(anchor) || anchor > start) return null;
  if (interval === "day" || interval === "week") {
    const cycle = count * DAY * (interval === "week" ? 7 : 1);
    return (start - anchor) % cycle === 0 ? start + cycle : null;
  }
  if (interval !== "month" && interval !== "year") return null;
  const cycle = count * (interval === "year" ? 12 : 1);
  const from = new Date(start * 1000);
  const anchored = new Date(anchor * 1000);
  const elapsed =
    (from.getUTCFullYear() - anchored.getUTCFullYear()) * 12 +
    from.getUTCMonth() -
    anchored.getUTCMonth();
  if (
    from.getUTCDate() > 28 ||
    from.getUTCDate() !== anchored.getUTCDate() ||
    start % DAY !== anchor % DAY ||
    elapsed % cycle !== 0
  )
    return null;
  from.setUTCMonth(from.getUTCMonth() + cycle);
  return from.getTime() / 1000;
}
/** A trial that ended before the paid period cannot move the next one. The anchor
 * config is checked separately, so noReset must not refuse an agreeing one. */
function withoutSettledPast(sub: O, periodStart: unknown): O {
  const { trial_start: start, trial_end: end } = sub;
  const settled =
    isTimestamp(start) &&
    isTimestamp(end) &&
    isTimestamp(periodStart) &&
    start <= end &&
    end <= periodStart;
  return {
    ...sub,
    billing_cycle_anchor_config: null,
    ...(settled ? { trial_start: null, trial_end: null } : {}),
  };
}
/**
 * Same-cadence duration for a retained configure response. It independently
 * checks the provider-computed end; it never takes an expected end from a caller.
 */
export function calendarPending(state: FuturePeriod) {
  const profile = get(state.desired, "profile"),
    target = get(state.target, "recurring"),
    start = state.expected.periodEnd,
    count = target.interval_count;
  if (
    profile.billingMode !== "classic" ||
    profile.cadence !== "same" ||
    profile.anchor !== "ordinary" ||
    target.usage_type !== "licensed" ||
    state.schedule.end_behavior !== "release" ||
    ![state.originalSub, state.sub].every(
      (sub) =>
        configuredAnchorAgrees(sub) &&
        noReset(withoutSettledPast(sub, state.expected.periodStart)),
    ) ||
    !isTimestamp(start) ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 1
  )
    return false;
  const desired = object(array(get(state.desired, "payload").phases)[1]),
    duration = get(desired, "duration");
  if (
    duration.interval !== target.interval ||
    duration.interval_count !== count ||
    desired.billing_cycle_anchor !== "automatic" ||
    state.targetPhase.billing_cycle_anchor !== "automatic" ||
    !state.phases.every((raw) => {
      const phase = object(raw);
      return (
        phase.trial === false &&
        phase.trial_end === null &&
        phase.billing_thresholds === null
      );
    })
  )
    return false;
  const end = calendarEnd(
    start,
    state.originalSub.billing_cycle_anchor,
    target.interval,
    count,
  );
  if (end === null || !Number.isSafeInteger(end)) return false;
  need(
    state.targetPhase.start_date === start &&
      state.targetPhase.end_date === end,
    "target_phase_duration_mismatch",
  );
  return true;
}
