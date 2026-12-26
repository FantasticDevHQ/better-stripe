import { renewalProviderRefusal } from "../../../../shared/renewalReplay.js";
import type { RenewalAttachmentActionCtx } from "../../../renewalAttachmentTypes.js";
import { readMaintainedRootComponent } from "../internal/producer/classOwnedActionRoot.js";

type Failure = { phase?: string; diagnostics?: unknown } | undefined;
/**
 * Keeps a definitive refusal of the original write, so a restart can read it.
 * True only when Stripe refused and the journal retained that answer.
 */
export async function retainOriginalRefusal(
  root: object,
  ctx: RenewalAttachmentActionCtx,
  operationId: string,
  attemptId: string,
  failure: Failure,
) {
  const diagnostics =
    failure?.phase === "post"
      ? renewalProviderRefusal(failure.diagnostics)
      : null;
  if (!diagnostics) return false;
  const { mutations } = readMaintainedRootComponent(root).renewalOperations;
  return ctx
    .runMutation(mutations.retainProviderRefusal, {
      operationId,
      attemptId,
      diagnostics,
    })
    .then(
      () => true,
      () => false,
    );
}
