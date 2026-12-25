import Stripe from "stripe";
import { types } from "node:util";
import { ATTACHMENT_API_VERSION } from "../../attachmentProfile.js";
import { captureInitialJournalSelection } from "../producer/classOwnedActionRoot.js";
import type { UnattachedOperation } from "./attachmentHistory.js";
import { captureObservationReply, safeReadDiagnostics } from "./capture.js";
import type { ObservationInvocationState } from "./invocation.js";
import { subscriptionReadPath } from "./profile.js";
import { observationData as object, type Diagnostics } from "./types.js";

export type UnattachedReading =
  | Readonly<{ state: "none"; observedAt: number }>
  | Readonly<{
      state: "unknown" | "conflict";
      reason:
        | "provider_read_failed"
        | "unacknowledged_schedule"
        | "subscription_not_active"
        | "provider_identity_conflict"
        | "original_item_changed"
        | "original_period_changed"
        | "unsupported_provider_material";
      diagnostics?: Diagnostics;
      observedAt: number;
    }>;
const method = Object.getOwnPropertyDescriptor(
  Stripe.prototype,
  "rawRequest",
)?.value;
/** An ID, or an expanded resource of the expected kind and mode. */
function reference(value: unknown, kind: string, livemode: boolean) {
  if (typeof value === "string") return value;
  const expanded = object(value);
  return expanded.object === kind &&
    expanded.livemode === livemode &&
    expanded.deleted !== true
    ? expanded.id
    : null;
}

function classify(body: unknown, operation: UnattachedOperation) {
  const { expected, customerId } = operation,
    subscription = object(body);
  if (
    subscription.id !== expected.subscriptionId ||
    subscription.object !== "subscription" ||
    subscription.livemode !== expected.livemode ||
    subscription.customer_account !== expected.customerAccountId ||
    reference(subscription.customer, "customer", expected.livemode) !==
      customerId
  )
    return ["conflict", "provider_identity_conflict"] as const;
  if (subscription.status !== "active" || subscription.deleted === true)
    return ["unknown", "subscription_not_active"] as const;
  // An observed schedule without a retained receipt is never adopted.
  if (subscription.schedule !== null)
    return subscription.schedule === undefined
      ? (["unknown", "unsupported_provider_material"] as const)
      : (["unknown", "unacknowledged_schedule"] as const);
  const items = object(subscription.items);
  if (!Array.isArray(items.data) || items.has_more !== false)
    return ["unknown", "unsupported_provider_material"] as const;
  if (items.data.length !== 1)
    return ["conflict", "original_item_changed"] as const;
  const item = object(items.data[0]);
  if (
    item.id !== expected.itemId ||
    item.subscription !== expected.subscriptionId ||
    reference(item.price, "price", expected.livemode) !==
      expected.currentPriceId
  )
    return ["conflict", "original_item_changed"] as const;
  // The returned boundary belongs to this paid period only.
  if (
    item.current_period_start !== expected.periodStart ||
    item.current_period_end !== expected.periodEnd
  )
    return ["unknown", "original_period_changed"] as const;
  return ["none", null] as const;
}
/** One authorized GET of the original subscription. Nothing else is looked up. */
export async function readUnattachedSubscription(
  state: ObservationInvocationState,
  operation: UnattachedOperation,
): Promise<UnattachedReading> {
  const selection = captureInitialJournalSelection(
    state.binding,
    ATTACHMENT_API_VERSION,
  );
  const client = selection.select();
  function guard() {
    selection.check();
    if (
      !client ||
      typeof client !== "object" ||
      types.isProxy(client) ||
      Object.getPrototypeOf(client) !== Stripe.prototype ||
      Object.prototype.hasOwnProperty.call(client, "rawRequest") ||
      typeof method !== "function"
    )
      throw Error("FRESH_OBSERVATION_UNBOUND");
  }
  await state.authorizeUnchanged();
  const settled = await state.owned(
    () =>
      (
        Reflect.apply(method, client, [
          "GET",
          subscriptionReadPath(operation.expected.subscriptionId),
          undefined,
          { apiVersion: ATTACHMENT_API_VERSION, maxNetworkRetries: 0 },
        ]) as Promise<unknown>
      ).then(
        (value) => ({ body: captureObservationReply(value) }),
        (error: unknown) => ({ diagnostics: safeReadDiagnostics(error) }),
      ),
    guard,
  );
  await state.authorizeUnchanged();
  const observedAt = Math.floor(state.check().wallMs / 1000);
  if ("diagnostics" in settled)
    return Object.freeze({
      state: "unknown",
      reason: "provider_read_failed",
      diagnostics: settled.diagnostics,
      observedAt,
    });
  let result: ReturnType<typeof classify>;
  try {
    result = classify(settled.body, operation);
  } catch {
    result = ["unknown", "unsupported_provider_material"];
  }
  return Object.freeze(
    result[0] === "none"
      ? { state: result[0], observedAt }
      : { state: result[0], reason: result[1], observedAt },
  );
}
