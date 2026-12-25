import type { RenewalAttachmentActionCtx } from "./renewalAttachmentTypes.js";
import type {
  ObserveRenewalPriceReplacementOptions,
  ObserveRenewalPriceReplacementResult,
  ReadRenewalWitnessOptions,
  ReadRenewalWitnessResult,
} from "./renewalObservationTypes.js";

export type ObservationExecutor = Readonly<{
  observe(
    root: object,
    ctx: RenewalAttachmentActionCtx,
    options: ObserveRenewalPriceReplacementOptions,
  ): Promise<ObserveRenewalPriceReplacementResult>;
  readWitness(
    root: object,
    ctx: RenewalAttachmentActionCtx,
    options: ReadRenewalWitnessOptions,
  ): Promise<ReadRenewalWitnessResult>;
}>;
let executor: ObservationExecutor | undefined;
/** Private registration from the public Node entrypoint only. */
export function bindNodeObservationExecutor(value: ObservationExecutor) {
  if (executor && executor !== value)
    throw Error("RENEWAL_OBSERVATION_RUNTIME_ALREADY_BOUND");
  executor = value;
}
export function nodeObservationExecutor(): ObservationExecutor {
  if (!executor) throw Error("RENEWAL_OBSERVATION_REQUIRES_NODE_ENTRYPOINT");
  return executor;
}
