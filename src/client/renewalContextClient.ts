import { nodeObservationExecutor } from "./renewalObservationRuntime.js";
import type {
  ObserveRenewalPriceReplacementOptions,
  ReadRenewalWitnessOptions,
} from "./renewalObservationTypes.js";
import { invokeNodeReplay } from "./renewalReplayRuntime.js";
import type { ReplayRenewalOperationOptions } from "./renewalReplayTypes.js";
import { invokeNodeConfiguration } from "./renewalConfigurationRuntime.js";
import type { ConfigureRenewalScheduleOptions } from "./renewalConfigurationTypes.js";
import { PaymentSourceClient } from "./paymentSource/client.js";
import type { RunCtx } from "./helpers.js";
import { invokeNodeAttachment } from "./renewalAttachmentRuntime.js";
import type {
  AttachRenewalScheduleOptions,
  RenewalAttachmentActionCtx,
} from "./renewalAttachmentTypes.js";
import {
  readRenewalPriceReplacementContext,
  type ReadRenewalPriceReplacementContextOptions,
} from "./billing/renewalAttach/reader.js";

/** Provider context acquisition inherited by the public server client. */
export abstract class RenewalContextClient extends PaymentSourceClient {
  abstract readonly stripeApiVersion: string;

  /** Explicit single-attempt attachment. Import BetterStripe from the Node entrypoint. */
  attachRenewalSchedule(
    ctx: RenewalAttachmentActionCtx,
    options: AttachRenewalScheduleOptions,
  ) {
    return invokeNodeAttachment(this, ctx, options);
  }

  configureRenewalSchedule(
    ctx: RenewalAttachmentActionCtx,
    options: ConfigureRenewalScheduleOptions,
  ) {
    return invokeNodeConfiguration(this, ctx, options);
  }

  /**
   * After a restart, sends one retained attach or configure request again with
   * its original idempotency key. At most once per operation, never
   * automatically. Import BetterStripe from the Node entrypoint.
   */
  replayRenewalOperation(
    ctx: RenewalAttachmentActionCtx,
    options: ReplayRenewalOperationOptions,
  ) {
    return invokeNodeReplay(this, ctx, options);
  }

  /**
   * Read-only provider state of one replacement: `none`, `attached_incomplete`,
   * `pending` or `effective`. Import BetterStripe from the Node entrypoint.
   */
  async observeRenewalPriceReplacement(
    ctx: RenewalAttachmentActionCtx,
    options: ObserveRenewalPriceReplacementOptions,
  ) {
    return nodeObservationExecutor().observe(this, ctx, options);
  }

  /** Retained evidence of a past effective observation. Makes no provider call. */
  async readRenewalWitness(
    ctx: RenewalAttachmentActionCtx,
    options: ReadRenewalWitnessOptions,
  ) {
    return nodeObservationExecutor().readWitness(this, ctx, options);
  }

  /** Context only. Hosts authorize exact selectors; no attachment occurs. */
  async readRenewalPriceReplacementContext(
    _ctx: RunCtx,
    opts: ReadRenewalPriceReplacementContextOptions,
  ) {
    return readRenewalPriceReplacementContext(
      this.stripe({ singleAttempt: true }),
      opts,
      this.stripeApiVersion,
    );
  }
}
