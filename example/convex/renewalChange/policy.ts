import type { Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { historyActor } from "../billing/history/actor";
import type { expectedSelectors } from "./schema";

/** This app's stable names for its authorization records and component install. */
export const AUTHORIZATION_SCOPE = "renewal-example";
export const COMPONENT_SCOPE = "primary";
export const APPROVAL_MS = 30 * 60_000;
/** Longer than the SDK's 35-second window, so nothing can still be in flight. */
const INTERRUPTED_MS = 60_000;

export async function ownChange(
  ctx: QueryCtx | MutationCtx,
  changeId: Id<"renewalChanges">,
) {
  const user = await historyActor(ctx);
  const change = await ctx.db.get("renewalChanges", changeId);
  if (
    !change ||
    change.userId !== user._id ||
    change.tokenIdentifier !== user.authTokenIdentifier
  )
    throw new Error("Renewal change not found");
  return change;
}

export function approved(change: Doc<"renewalChanges">, now: number) {
  return (
    change.consent !== null &&
    !change.consent.withdrawn &&
    change.consent.expiresAtMs > now
  );
}

/**
 * A new attempt is allowed only when Stripe certainly received nothing. An
 * unknown, conflicting or acknowledged attachment is kept for investigation.
 */
export function mayStartAgain(change: Doc<"renewalChanges">, now: number) {
  if (change.attachment)
    return change.attachment.outcome?.status === "not_dispatched";
  return (
    change.schedulingStartedAt === null ||
    change.refusal !== null ||
    now - change.schedulingStartedAt > INTERRUPTED_MS
  );
}

type Expected = Infer<typeof expectedSelectors>;
export function sameSelectors(a: Expected, b: Expected) {
  return (Object.keys(a) as (keyof Expected)[]).every(
    (key) => a[key] === b[key],
  );
}
