import type { RenewalAttachmentActionCtx } from "./renewalAttachmentTypes.js";
import type {
  ReplayRenewalOperationOptions,
  ReplayRenewalOperationResult,
} from "./renewalReplayTypes.js";

export type ReplayExecutor = (
  root: object,
  ctx: RenewalAttachmentActionCtx,
  options: ReplayRenewalOperationOptions,
) => Promise<ReplayRenewalOperationResult>;
let executor: ReplayExecutor | undefined;
/** Private registration from the public Node entrypoint only. */
export function bindNodeReplayExecutor(value: ReplayExecutor) {
  if (executor && executor !== value)
    throw Error("RENEWAL_REPLAY_RUNTIME_ALREADY_BOUND");
  executor = value;
}
export async function invokeNodeReplay(
  root: object,
  ctx: RenewalAttachmentActionCtx,
  options: ReplayRenewalOperationOptions,
) {
  if (!executor) throw Error("RENEWAL_REPLAY_REQUIRES_NODE_ENTRYPOINT");
  return executor(root, ctx, options);
}
