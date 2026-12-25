import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

export type RenewalChange = FunctionReturnType<
  typeof api.renewalChange.queries.list
>[number];
export type RenewalState = {
  label: string;
  detail: string;
  tone: "neutral" | "progress" | "success" | "problem";
  /** Which reviewed price Stripe bills today, as far as we can prove it. */
  billing: "current" | "target";
  /** Stripe certainly received nothing, so a new review is safe. */
  mayReview: boolean;
};

const unchanged =
  "Nothing was sent to Stripe. Reload the terms to see your current price.";
const investigate =
  "Stripe may have received the request. It will not be sent again. Check again, or contact support.";

/** Only Stripe-confirmed reads may say scheduled or effective. */
export function describeRenewal(change: RenewalChange): RenewalState {
  const { terms, approval, observation, attachment, configuration } = change;
  const state = (
    label: string,
    detail: string,
    tone: RenewalState["tone"],
    rest: Partial<RenewalState> = {},
  ): RenewalState => ({
    label,
    detail,
    tone,
    billing: "current",
    mayReview: false,
    ...rest,
  });
  if (!terms)
    return state(
      "Not reviewed",
      "Load the current terms from Stripe to see this change.",
      "neutral",
      { mayReview: true },
    );
  if (attachment?.outcome?.status === "not_dispatched")
    return state("Refused", unchanged, "problem", { mayReview: true });
  switch (observation?.status) {
    case "none":
      return state(
        "Not scheduled",
        "Stripe confirms the current price with no scheduled change.",
        "neutral",
      );
    case "attached_incomplete":
      return state(
        "Attached, not complete",
        "Stripe has a schedule for this subscription, but no new price is set. Your current price continues.",
        "problem",
      );
    case "pending":
      return state(
        "Scheduled",
        "Stripe confirms the new price starts at renewal. Your current price applies until then.",
        "progress",
      );
    case "effective":
      return state(
        "Effective",
        "Stripe confirms the new price is active.",
        "success",
        { billing: "target" },
      );
    case "unknown":
      return state("Unknown", investigate, "problem");
    case "conflict":
      return state(
        "Conflict",
        "Stripe's data no longer matches this change. Contact support before changing anything else.",
        "problem",
      );
    case "refused":
      return state(
        "Check refused",
        "This account may not read the change right now.",
        "problem",
      );
  }
  if (attachment?.outcome?.status === "attached_incomplete") {
    if (configuration?.outcome?.status === "configure_acknowledged")
      return state(
        "Accepted by Stripe",
        "Stripe accepted the new price. Check with Stripe to confirm the schedule.",
        "progress",
      );
    if (change.refusal || configuration?.outcome?.status === "not_dispatched")
      return state(
        "Attached, not complete",
        "Stripe has a schedule for this subscription, but no new price was set. Your current price continues.",
        "problem",
      );
    if (!configuration?.outcome)
      return state(
        "Attached, not complete",
        "Stripe has a schedule. Setting the new price now.",
        "progress",
      );
  }
  if (attachment?.outcome) return state("Unknown", investigate, "problem");
  if (change.refusal && !attachment)
    return state("Refused", unchanged, "problem", { mayReview: true });
  if (change.schedulingStartedAt !== null)
    return state(
      "Scheduling",
      "Sending this change to Stripe. If it does not finish within a minute, contact support.",
      "progress",
    );
  if (approval && !approval.withdrawn)
    return state(
      "Approved",
      "You approved these terms. Nothing has been sent to Stripe yet.",
      "neutral",
      { mayReview: true },
    );
  return state(
    "Current terms",
    "Review the change below. Nothing happens until you approve it.",
    "neutral",
    { mayReview: true },
  );
}
