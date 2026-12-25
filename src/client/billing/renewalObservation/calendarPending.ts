import { array, get, need, object, type O } from "./common.js";
import { noReset, type FuturePeriod } from "./weeklyPending.js";

const DAY = 86_400;
/** Exact UTC calendar addition. Days 29-31 depend on month length: no result. */
function calendarEnd(
  start: number,
  anchor: unknown,
  interval: unknown,
  count: number,
) {
  if (interval === "day" || interval === "week")
    return start + count * DAY * (interval === "week" ? 7 : 1);
  if (interval !== "month" && interval !== "year") return null;
  if (typeof anchor !== "number" || !Number.isSafeInteger(anchor)) return null;
  const from = new Date(start * 1000);
  const anchored = new Date(anchor * 1000);
  // The provider derives period ends from the anchor, so the boundary must be on it.
  if (
    from.getUTCDate() > 28 ||
    from.getUTCDate() !== anchored.getUTCDate() ||
    start % DAY !== anchor % DAY ||
    (interval === "year" && from.getUTCMonth() !== anchored.getUTCMonth())
  )
    return null;
  from.setUTCMonth(from.getUTCMonth() + count * (interval === "year" ? 12 : 1));
  return from.getTime() / 1000;
}
/** A trial that ended before the paid period cannot move the next one. */
function settledTrial(sub: O, periodStart: unknown): O {
  const { trial_start: start, trial_end: end } = sub;
  const settled =
    typeof start === "number" &&
    typeof end === "number" &&
    typeof periodStart === "number" &&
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
    ![state.originalSub, state.sub].every((sub) =>
      noReset(settledTrial(sub, state.expected.periodStart)),
    ) ||
    typeof start !== "number" ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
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
