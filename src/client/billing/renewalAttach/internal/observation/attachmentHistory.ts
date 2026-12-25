import {
  canonicalInitialBasis,
  canonicalJournalRecord,
} from "../../../../../shared/renewalOperationJournal.js";
import {
  attachedConfiguration,
  type AttachedParentRecord,
} from "../../../../renewalConfigurationPreparation.js";
import { reconstructConfigurationV2 } from "../../../renewalV2/index.js";
import {
  ATTACHMENT_API_VERSION,
  NODE_ATTACHMENT_PROFILE,
} from "../../attachmentProfile.js";
import { closed, freeze, sevenWire } from "../c10/ownData.js";
import {
  checkOperationLoad,
  matchConfigureDATA,
  object,
  text,
  requireConfigure as need,
} from "../producer/configureJournalData.js";
import { captureHistoryStage } from "./historyEvents.js";
import { verifyAttachmentHistory } from "./history.js";
import { captureObservationRecord, verifyObservationRecord } from "./record.js";
import { ObservationRefusal } from "./readerAuthorization.js";

function attachmentRecord(recordJSON: unknown): AttachedParentRecord {
  const record = JSON.parse(canonicalJournalRecord(text(recordJSON)).json);
  need(
    record.schemaVersion === 2 &&
      record.stage === "attach" &&
      record.profile === NODE_ATTACHMENT_PROFILE &&
      record.apiVersion === ATTACHMENT_API_VERSION &&
      record.account.livemode === false,
  );
  return record;
}
export type UnattachedOperation = ReturnType<typeof readUnattachedOperation>;
/** Selectors of an original operation that retained no provider schedule. */
export function readUnattachedOperation(raw: unknown, operationId: string) {
  const load = object(raw);
  need(load.operationId === operationId);
  const record = attachmentRecord(load.recordJSON);
  return freeze({
    expected: record.attachRequest.preparation.expected,
    customerId: text(record.originalBundle.wireBillingCustomer.id),
  });
}
/**
 * Acknowledged attachment without a configure attempt. The projected request is a
 * comparison baseline for reads; nothing reserves, dispatches or retains it.
 */
export async function captureRetainedAttachmentHistory(raw: unknown) {
  const parent = captureHistoryStage(raw, "attach");
  let original: AttachedParentRecord;
  try {
    original = attachmentRecord(parent.reservation.recordJSON);
  } catch (error) {
    throw new ObservationRefusal("unsupported_execution_profile", error);
  }
  const acknowledgement = closed(parent.acknowledgement, [
    "retention",
    "receiptJSON",
  ]);
  const at = original.attachRequest.firstDispatchedAt;
  const configuration = attachedConfiguration(
    original,
    JSON.parse(text(acknowledgement.receiptJSON)),
    { configureKey: "observation-comparison-only", firstDispatchedAt: at },
  );
  const rebuilt = await reconstructConfigurationV2(configuration);
  need(rebuilt.material && "requestIdentity" in rebuilt.result);
  const receipt = rebuilt.material.receipt;
  const captured = captureObservationRecord({
    configuration,
    request: rebuilt.result,
    attachReceipt: receipt,
    originalBundle: original.originalBundle,
  });
  verifyObservationRecord(captured, rebuilt.result, receipt);
  matchConfigureDATA(original.account, {
    mode: "platform",
    stripeAccount: null,
    livemode: receipt.livemode,
  });
  matchConfigureDATA(original.dispatch, sevenWire(receipt.request));
  need(
    parent.reservation.requestBinding ===
      receipt.request.requestIdentity.binding,
  );
  const basisJSON = text(
    object(object(parent.operation).initialBasis).basisJSON,
  );
  need(
    canonicalInitialBasis(parent.reservation.timingPolicyJSON, basisJSON)
      .basisJSON === basisJSON,
  );
  checkOperationLoad(parent.operation, parent.reservation, basisJSON);
  return freeze({
    status: "retained_attachment_history_data" as const,
    record: captured.record,
    configureHead: 0,
    configureReceipt: null,
    rawConfigureReceipt: null,
    attachmentReceipt: receipt,
    attachmentRetention: await verifyAttachmentHistory(parent, receipt),
    configureRetention: null,
    snapshot: { parent: raw, configure: null },
    operationalAuthority: false as const,
    authenticationEstablished: false as const,
    publicDeliveryEstablished: false as const,
  });
}
/** A stored configure operation that never reserved an attempt has no history of its own. */
export function isUnattemptedConfiguration(
  raw: unknown,
  parentOperationId: string,
) {
  const load = object(raw);
  if (load.activeAttempt !== null) return false;
  const record = object(JSON.parse(text(load.recordJSON)));
  need(
    record.stage === "configure" &&
      object(record.parentAttachment).operationId === parentOperationId,
  );
  return true;
}
