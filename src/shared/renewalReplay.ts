/**
 * No original request can still be in flight after this: its owner stops at 35
 * seconds and Stripe's client abandons a request after 80.
 */
const REPLAY_OPENS_AFTER_SECONDS = 120;
/** Stripe keeps an idempotency key for at least 24 hours. */
const PROVIDER_KEY_SECONDS = 86_400;
/** Leaves the claimed replay time to reach Stripe before the key or period ends. */
const REPLAY_MARGIN_SECONDS = 60;

export type RenewalReplayPolicy = {
  firstDispatchedAt: number;
  periodEnd: number;
  endWallMs: number;
};
/** Fixed by the original request, so a second reader derives the same window. */
export function renewalReplayWindow(policy: RenewalReplayPolicy) {
  return {
    opensAtMs: Math.max(
      policy.endWallMs,
      (policy.firstDispatchedAt + REPLAY_OPENS_AFTER_SECONDS) * 1000,
    ),
    closesAtMs:
      (Math.min(
        policy.firstDispatchedAt + PROVIDER_KEY_SECONDS,
        policy.periodEnd,
      ) -
        REPLAY_MARGIN_SECONDS) *
      1000,
  };
}

export type RenewalProviderRefusal = {
  statusCode: 400 | 402;
  type: "StripeInvalidRequestError" | "StripeCardError";
  code?: string;
  requestId?: string;
};
/**
 * Only answers that prove the keyed write did not happen. Authentication, rate
 * limit, conflict and server errors can hide an earlier success, so they stay
 * unknown.
 */
export function renewalProviderRefusal(
  diagnostics: unknown,
): RenewalProviderRefusal | null {
  if (!diagnostics || typeof diagnostics !== "object") return null;
  const { statusCode, type, code, requestId } = diagnostics as Record<
    string,
    unknown
  >;
  if (
    (statusCode !== 400 && statusCode !== 402) ||
    (type !== "StripeInvalidRequestError" && type !== "StripeCardError")
  )
    return null;
  return {
    statusCode,
    type,
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof requestId === "string" ? { requestId } : {}),
  };
}
