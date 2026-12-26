import type { FunctionReference } from "convex/server";
import type { RenewalPriceReplacementExpected } from "./billing/renewalReplacementSchema.js";
import type {
  RenewalConfigurationReceiptV2,
  RenewalScheduleAttachmentReceiptV2,
} from "./billing/renewalV2/index.js";
import type { RenewalProviderRefusal } from "../shared/renewalReplay.js";

/** Sent to the host query. It must return exactly `true` to allow the replay. */
export type RenewalReplayAuthorization = {
  capability: "renewal_replay_v1";
  stage: "attach" | "configure";
  operationId: string;
  /** The parent attachment of a configure operation, otherwise null. */
  attachmentOperationId: string | null;
  authorizationScope: string;
  authorizationId: string;
  authorizationRevision: number;
  logicalOperationId: string;
  requestBinding: string;
  expected: RenewalPriceReplacementExpected;
};
export type ReplayRenewalOperationOptions = {
  operationId: string;
  requestBinding: string;
  authorizationQuery: FunctionReference<
    "query",
    "public" | "internal",
    RenewalReplayAuthorization,
    boolean
  >;
};
export type RenewalReplayRefusalReason =
  | "test_mode_key_required"
  | "operation_not_found"
  | "unsupported_execution_profile"
  | "not_authorized"
  | "never_dispatched"
  | "outcome_already_retained"
  | "replay_already_used"
  | "replay_not_open_yet"
  | "replay_window_closed"
  | "provider_read_failed"
  | "provider_state_changed"
  | "replay_claim_unconfirmed"
  | "replay_deadline_exceeded";

type Attempted = {
  operationId: string;
  attemptId: string;
  /** True when this call sent the replay. False when the journal answered. */
  replayed: boolean;
};
export type ReplayRenewalOperationResult =
  | (Attempted & {
      status: "attached_incomplete";
      receipt: RenewalScheduleAttachmentReceiptV2;
    })
  | (Attempted & {
      status: "configure_acknowledged";
      receipt: RenewalConfigurationReceiptV2;
    })
  | (Attempted & { status: "refused"; refusal: RenewalProviderRefusal })
  /** This call sent no write. It says nothing about the original request. */
  | {
      status: "not_replayed";
      operationId: string;
      reason: RenewalReplayRefusalReason;
    }
  | {
      status: "conflict";
      operationId: string;
      reason: "request_binding_mismatch" | "provider_conflict";
    }
  | (Attempted & {
      status: "timeout";
      outcome: "unknown";
      reason: "replay_deadline_exceeded";
    })
  | (Attempted & {
      status: "unknown";
      reason: "replay_not_acknowledged" | "provider_response_unverified";
    });
