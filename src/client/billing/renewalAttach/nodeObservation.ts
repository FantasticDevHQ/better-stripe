import type { ObservationExecutor } from "../../renewalObservationRuntime.js";
import type {
  ObserveRenewalPriceReplacementResult,
  RenewalReplacementIdentity,
  RenewalWitnessRetention,
} from "../../renewalObservationTypes.js";
import type { RenewalPriceReplacementExpected } from "../renewalReplacementSchema.js";
import { bindNodeObservationProfiles } from "./internal/operations/nodeObservationProfile.js";
import {
  observeNodeRenewal,
  readNodeRenewalWitness,
  type WitnessRetentionOutcome,
} from "./internal/observation/freshActor.js";
import { ObservationRefusal } from "./internal/observation/readerAuthorization.js";
import { readMaintainedRootComponent } from "./internal/producer/classOwnedActionRoot.js";

type Observation = Awaited<ReturnType<typeof observeNodeRenewal>>;
type Fresh = Exclude<Observation, { status: "unattached_observation_data" }>;

function need(value: unknown): asserts value {
  if (!value) throw Error("INVALID_RENEWAL_OBSERVATION_OPTIONS");
}
const identifier = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 255;
function hasTestKey(root: object) {
  const key: unknown = Object.getOwnPropertyDescriptor(root, "_apiKey")?.value;
  return typeof key === "string" && /^[rs]k_test_/.test(key);
}
/** Fixed reasons only. Host and provider error text never reaches the result. */
function failure(attachmentOperationId: string, error: unknown) {
  if (error instanceof ObservationRefusal)
    return {
      status: "refused" as const,
      attachmentOperationId,
      reason: error.reason,
    };
  return {
    status: "unknown" as const,
    attachmentOperationId,
    reason:
      error instanceof Error &&
      error.message === "OBSERVATION_HISTORY_READER_EXPIRED"
        ? ("observation_deadline_exceeded" as const)
        : ("observation_unavailable" as const),
  };
}
function identityOf(
  operations: Pick<
    RenewalReplacementIdentity,
    "attachmentOperationId" | "configurationOperationId"
  >,
  expected: RenewalPriceReplacementExpected,
  scheduleId: string | null,
  observedAt: number,
): RenewalReplacementIdentity {
  return {
    ...operations,
    subscriptionId: expected.subscriptionId,
    scheduleId,
    originalPriceId: expected.currentPriceId,
    targetPriceId: expected.targetPriceId,
    effectivePeriodBoundary: expected.periodEnd,
    observedAt,
  };
}
function retentionOf(
  output: Fresh,
  effective: boolean,
): RenewalWitnessRetention {
  const { witnessRetention: retention } = output as {
    witnessRetention?: WitnessRetentionOutcome | null;
  };
  if (!retention)
    return {
      status: "not_retained",
      reason: effective ? "configuration_not_attempted" : "not_effective",
    };
  if (retention.status === "conflict") return retention;
  const d = retention.descriptor;
  return {
    status: "retained",
    witnessRowId: d.witnessRowId,
    payloadBinding: d.payloadBinding,
    scope: {
      identity: d.identity,
      providerScope: {
        mode: "platform",
        stripeAccount: null,
        livemode: d.livemode,
        customerAccountId: d.customerAccountId,
        customerId: d.customerId,
        subscriptionId: d.subscriptionId,
        scheduleId: d.scheduleId,
      },
      configureRequestBinding:
        output.history.record.request.requestIdentity.binding,
      observedItemId: d.observedItemId,
      nativePeriod: d.nativePeriod,
    },
  };
}
/** Only a complete provider comparison names a state. The clock never does. */
function classify(output: Fresh) {
  const { evidence, failure: rejected } = output;
  const scheduleStatus = evidence?.lifecycle.providerStatus ?? null;
  const unresolved = (status: "unknown" | "conflict", reason: string) => ({
    status,
    reason,
    scheduleStatus,
    ...(rejected ? { diagnostics: { ...rejected.diagnostics } } : {}),
  });
  if (output.status === "observation_provider_rejected")
    return unresolved("unknown", "provider_read_failed");
  if (output.status === "observation_conflict")
    return unresolved("conflict", "provider_identity_conflict");
  if (!evidence || output.status !== "fresh_observation_data")
    return unresolved("unknown", "unsupported_provider_material");
  const material = evidence.currentMaterial;
  switch (material.predicate) {
    case "attached_unconfigured_match":
      return { status: "attached_incomplete" as const };
    case "pending_material_match":
      return { status: "pending" as const };
    case "current_target_material_match":
      return evidence.invoiceEvidence.predicate === "invoice_lines_correlated"
        ? {
            status: "effective" as const,
            observedItemId: material.observedItemId,
            nativePeriod: material.nativePeriod,
          }
        : unresolved("unknown", "renewal_invoice_not_correlated");
    default:
      if (
        scheduleStatus !== null &&
        ["canceled", "released", "completed"].includes(scheduleStatus) &&
        material.predicate === "unknown"
      )
        return unresolved("unknown", `schedule_${scheduleStatus}`);
      return unresolved(material.predicate, material.reason);
  }
}

export const nodeObservation: ObservationExecutor = Object.freeze({
  async observe(root, ctx, options) {
    need(options && typeof options === "object");
    const {
      attachmentOperationId,
      configurationOperationId = null,
      componentScope,
      observationQuery,
      invoiceQuery,
      retainWitness,
    } = options;
    need(
      identifier(attachmentOperationId) &&
        identifier(componentScope) &&
        observationQuery &&
        invoiceQuery &&
        (configurationOperationId === null ||
          (identifier(configurationOperationId) &&
            configurationOperationId !== attachmentOperationId)) &&
        (!retainWitness ||
          (identifier(retainWitness.witnessId) &&
            retainWitness.retentionQuery &&
            configurationOperationId !== null)),
    );
    if (!hasTestKey(root))
      return {
        status: "refused",
        attachmentOperationId,
        reason: "test_mode_key_required",
      };
    const operations = { attachmentOperationId, configurationOperationId };
    try {
      const output = await observeNodeRenewal(
        root,
        {
          actualActionCtx: ctx,
          parentOperationId: attachmentOperationId,
          operationId: configurationOperationId,
        },
        bindNodeObservationProfiles(
          readMaintainedRootComponent(root),
          componentScope,
          {
            observation: observationQuery,
            invoices: invoiceQuery,
            retain: retainWitness?.retentionQuery ?? null,
            read: null,
          },
        ),
        retainWitness?.witnessId ?? null,
      );
      if (output.status === "unattached_observation_data") {
        const { reading, operation } = output;
        const identity = identityOf(
          operations,
          operation.expected,
          null,
          reading.observedAt,
        );
        if (reading.state === "none") return { status: "none", ...identity };
        return {
          status: reading.state,
          reason: reading.reason,
          scheduleStatus: null,
          ...(reading.diagnostics
            ? { diagnostics: { ...reading.diagnostics } }
            : {}),
          ...identity,
        };
      }
      const state = classify(output);
      return {
        ...state,
        ...identityOf(
          operations,
          output.history.record.configuration.preparation.expected,
          output.history.attachmentReceipt.scheduleId,
          output.observedAt,
        ),
        ...(retainWitness
          ? { witness: retentionOf(output, state.status === "effective") }
          : {}),
      } satisfies ObserveRenewalPriceReplacementResult;
    } catch (error) {
      return failure(attachmentOperationId, error);
    }
  },
  async readWitness(root, ctx, options) {
    need(options && typeof options === "object");
    const {
      attachmentOperationId,
      configurationOperationId,
      componentScope,
      witnessId,
      observationQuery,
      witnessQuery,
    } = options;
    need(
      identifier(attachmentOperationId) &&
        identifier(configurationOperationId) &&
        configurationOperationId !== attachmentOperationId &&
        identifier(componentScope) &&
        identifier(witnessId) &&
        observationQuery &&
        witnessQuery,
    );
    if (!hasTestKey(root))
      return {
        status: "refused",
        attachmentOperationId,
        reason: "test_mode_key_required",
      };
    try {
      const { record, descriptor } = await readNodeRenewalWitness(
        root,
        {
          actualActionCtx: ctx,
          parentOperationId: attachmentOperationId,
          operationId: configurationOperationId,
        },
        bindNodeObservationProfiles(
          readMaintainedRootComponent(root),
          componentScope,
          {
            observation: observationQuery,
            invoices: null,
            retain: null,
            read: witnessQuery,
          },
        ),
        witnessId,
      );
      return {
        status: "retained",
        observedStatus: "effective",
        ...identityOf(
          { attachmentOperationId, configurationOperationId },
          record.configuration.preparation.expected,
          descriptor.scheduleId,
          Math.floor(descriptor.observedAtMs / 1000),
        ),
        witnessId,
        witnessRowId: descriptor.witnessRowId,
        payloadBinding: descriptor.payloadBinding,
        observedItemId: descriptor.observedItemId,
        nativePeriod: descriptor.nativePeriod,
      };
    } catch (error) {
      return failure(attachmentOperationId, error);
    }
  },
});
