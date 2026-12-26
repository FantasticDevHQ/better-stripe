import { ATTACHMENT_API_VERSION } from "../attachmentProfile.js";
import type { AttachedParentRecord } from "../../../renewalConfigurationPreparation.js";
import {
  constructRenewalConfigurationReceiptV2,
  constructRenewalScheduleAttachmentReceiptV2,
  type ConstructRenewalConfigurationReceiptV2Options,
} from "../../renewalV2/index.js";

type Shared = {
  schemaVersion: number;
  profile: string;
  apiVersion: string;
  account: { livemode: boolean };
};
type AttachRecord = Shared & AttachedParentRecord & { stage: "attach" };
type ConfigureRecord = Shared & {
  stage: "configure";
  dispatch: ConstructRenewalConfigurationReceiptV2Options["actualDispatch"];
  parentAttachment: { operationId: string };
  configureRecord: {
    configuration: ConstructRenewalConfigurationReceiptV2Options["configuration"];
    attachReceipt: { scheduleId: string };
    originalBundle: AttachedParentRecord["originalBundle"];
  };
};
export type ReplayRecord = AttachRecord | ConfigureRecord;

const PROFILES = {
  attach: "node-endive-attach-v1",
  configure: "node-endive-configure-v1",
};
/** The journal has already validated the complete record it returns. */
export function readReplayRecord(recordJSON: string): ReplayRecord | null {
  const record = JSON.parse(recordJSON) as ReplayRecord;
  return record.schemaVersion === 2 &&
    record.profile === PROFILES[record.stage] &&
    record.apiVersion === ATTACHMENT_API_VERSION &&
    record.account.livemode === false
    ? record
    : null;
}
/** The complete preparation, retained once per stage. */
export const preparationOf = (record: ReplayRecord) =>
  record.stage === "attach"
    ? record.attachRequest.preparation
    : record.configureRecord.configuration.preparation;

export type ReplayResponse = {
  body: Record<string, unknown>;
  transport: { status: number; requestId?: string };
};
/** Attachment events retain only the status; configuration keeps the transport. */
export const responseFields = (
  record: ReplayRecord,
  { body, transport }: ReplayResponse,
) =>
  record.stage === "attach"
    ? { body, status: transport.status }
    : { body, transport };
export const responseOf = (event: Record<string, unknown>): ReplayResponse => ({
  body: event.body as ReplayResponse["body"],
  transport: (event.transport ?? {
    status: event.status,
  }) as ReplayResponse["transport"],
});
/** Throws when the response does not belong to this exact request. */
export const receiptOf = (record: ReplayRecord, response: ReplayResponse) =>
  record.stage === "attach"
    ? constructRenewalScheduleAttachmentReceiptV2({
        attachRequest: record.attachRequest,
        actualDispatch: record.dispatch,
        providerSnapshot: response.body,
      })
    : constructRenewalConfigurationReceiptV2({
        configuration: record.configureRecord.configuration,
        actualDispatch: record.dispatch,
        providerSnapshot: response.body,
        transport: response.transport,
      });
