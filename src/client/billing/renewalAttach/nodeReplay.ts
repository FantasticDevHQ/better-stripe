import type Stripe from "stripe";
import { canonicalJournalEvent } from "../../../shared/renewalOperationJournal.js";
import { renewalProviderRefusal } from "../../../shared/renewalReplay.js";
import type { Component } from "../../helpers.js";
import type { RenewalAttachmentActionCtx } from "../../renewalAttachmentTypes.js";
import type { ReplayExecutor } from "../../renewalReplayRuntime.js";
import type {
  RenewalReplayAuthorization,
  RenewalReplayRefusalReason,
  ReplayRenewalOperationResult,
} from "../../renewalReplayTypes.js";
import { renewalSnapshot } from "../renewalReplacementSnapshot.js";
import type {
  RenewalConfigurationReceiptV2,
  RenewalScheduleAttachmentReceiptV2,
} from "../renewalV2/index.js";
import {
  ATTACHMENT_API_VERSION,
  ATTACHMENT_WORK_MS,
} from "./attachmentProfile.js";
import {
  captureInitialJournalSelection,
  captureMaintainedJournalBinding,
  readCheckedJournalActionRPC,
} from "./internal/producer/classOwnedActionRoot.js";
import {
  openReplayWindow,
  refusedByProviderState,
  sendRetainedRequest,
} from "./replay/provider.js";
import {
  preparationOf,
  readReplayRecord,
  receiptOf,
  responseFields,
  responseOf,
  type ReplayRecord,
  type ReplayResponse,
} from "./replay/record.js";

type Journal = Component["renewalOperations"];
type Loaded = NonNullable<
  Journal["queries"]["loadAuthorizedOperation"]["_returnType"]
>;
type Reservation =
  Journal["mutations"]["appendStageEvent"]["_args"]["reservation"];
type Attempt = {
  ctx: RenewalAttachmentActionCtx;
  journal: Journal;
  record: ReplayRecord;
  reservation: Reservation;
};

function acknowledged(
  { record, reservation }: Attempt,
  receipt: unknown,
  replayed: boolean,
): ReplayRenewalOperationResult {
  const { operationId, attemptId } = reservation;
  const fields = { operationId, attemptId, replayed };
  return record.stage === "attach"
    ? {
        status: "attached_incomplete",
        ...fields,
        receipt: receipt as RenewalScheduleAttachmentReceiptV2,
      }
    : {
        status: "configure_acknowledged",
        ...fields,
        receipt: receipt as RenewalConfigurationReceiptV2,
      };
}
async function append(
  { ctx, journal, record, reservation }: Attempt,
  sequence: 2 | 3,
  request: unknown,
  data: Record<string, unknown>,
) {
  const event = await canonicalJournalEvent(
    sequence,
    JSON.stringify(
      renewalSnapshot({
        event: sequence === 2 ? "response" : "receipt",
        stage: record.stage,
        request,
        ...data,
      }),
    ),
  );
  await ctx.runMutation(journal.mutations.appendStageEvent, {
    reservation,
    expectedSequence: sequence - 1,
    event: { sequence, binding: event.binding, dataJSON: event.json },
  });
}
async function readEvent(
  { ctx, journal, reservation }: Attempt,
  sequence: 1 | 2,
) {
  const event = await ctx.runQuery(journal.queries.readStageEvent, {
    operationId: reservation.operationId,
    attemptId: reservation.attemptId,
    sequence,
  });
  if (!event) throw Error("RENEWAL_JOURNAL_CONFLICT");
  return JSON.parse(event.dataJSON) as Record<string, unknown>;
}
/** Journal work only. Repeating it retains the same receipt. */
async function retainReceipt(
  attempt: Attempt,
  request: unknown,
  response: ReplayResponse,
) {
  const { ctx, journal, record, reservation } = attempt;
  const receipt = await receiptOf(record, response);
  await ctx.runMutation(journal.mutations.retainProviderAcknowledgement, {
    operationId: reservation.operationId,
    attemptId: reservation.attemptId,
    expectedSequence: 2,
    receiptJSON: JSON.stringify(renewalSnapshot(receipt)),
  });
  await append(attempt, 3, request, { receipt });
  return receipt;
}

function reservationOf(loaded: Loaded): Reservation | null {
  return loaded.activeAttempt
    ? ({
        ...loaded.activeAttempt,
        recordJSON: loaded.recordJSON,
      } as Reservation)
    : null;
}

/** One claimed send of the retained request, then its retained outcome. */
async function replay(
  attempt: Attempt,
  client: Stripe,
  requestBinding: string,
): Promise<ReplayRenewalOperationResult> {
  const { ctx, journal, record, reservation } = attempt;
  const { operationId, attemptId } = reservation;
  const stop = (
    reason: RenewalReplayRefusalReason,
  ): ReplayRenewalOperationResult => ({
    status: "not_replayed",
    operationId,
    reason,
  });
  const window = openReplayWindow(ATTACHMENT_WORK_MS);
  // The approved terms must still hold before the only replay is used.
  const changed = await refusedByProviderState(client, window, record);
  if (changed) return stop(changed);
  const dispatched = await readEvent(attempt, 1);
  const claim = await ctx
    .runMutation(journal.mutations.claimReplay, {
      operationId,
      attemptId,
      expectedRequestBinding: requestBinding,
    })
    .catch(() => null);
  // A lost claim reply may have committed. Never send without a confirmed claim.
  if (!claim) return stop("replay_claim_unconfirmed");
  if (claim.status !== "claimed") return stop(claim.reason);
  if (window.left() <= 0) return stop("replay_deadline_exceeded");
  const sent = await sendRetainedRequest(client, window, record);
  const uncertain = (
    reason: "replay_not_acknowledged" | "provider_response_unverified",
  ): ReplayRenewalOperationResult => ({
    status: "unknown",
    operationId,
    attemptId,
    replayed: true,
    reason,
  });
  if (sent.rejected) {
    const diagnostics = sent.rejected;
    const refusal = renewalProviderRefusal(diagnostics);
    if (refusal) {
      await ctx
        .runMutation(journal.mutations.retainProviderRefusal, {
          operationId,
          attemptId,
          diagnostics: refusal,
        })
        .catch(() => null);
      return {
        status: "refused",
        operationId,
        attemptId,
        replayed: true,
        refusal,
      };
    }
    if (
      diagnostics.statusCode === 409 ||
      diagnostics.type === "StripeIdempotencyError"
    )
      return { status: "conflict", operationId, reason: "provider_conflict" };
    if (diagnostics.code === "ETIMEDOUT" || window.left() <= 0)
      return {
        status: "timeout",
        outcome: "unknown",
        operationId,
        attemptId,
        replayed: true,
        reason: "replay_deadline_exceeded",
      };
    return uncertain("replay_not_acknowledged");
  }
  if (!sent.response) return uncertain("provider_response_unverified");
  try {
    const { request } = dispatched;
    // A response that is not this request's must never reach the journal.
    await receiptOf(record, sent.response);
    await append(attempt, 2, request, responseFields(record, sent.response));
    return acknowledged(
      attempt,
      await retainReceipt(attempt, request, sent.response),
      true,
    );
  } catch {
    return uncertain("provider_response_unverified");
  }
}

/** Host authorization precedes every provider request and every journal write. */
export const replayRenewalOperation: ReplayExecutor = async (
  root,
  ctx,
  options,
) => {
  if (
    !options ||
    typeof options.operationId !== "string" ||
    !options.operationId.trim() ||
    typeof options.requestBinding !== "string" ||
    !options.requestBinding.trim() ||
    !options.authorizationQuery
  )
    throw Error("INVALID_RENEWAL_REPLAY_OPTIONS");
  const { operationId, requestBinding, authorizationQuery } = options;
  const stop = (
    reason: RenewalReplayRefusalReason,
  ): ReplayRenewalOperationResult => ({
    status: "not_replayed",
    operationId,
    reason,
  });
  const key: unknown = Object.getOwnPropertyDescriptor(root, "_apiKey")?.value;
  if (typeof key !== "string" || !/^[rs]k_test_/.test(key))
    return stop("test_mode_key_required");
  const binding = await captureMaintainedJournalBinding(root, {
    actualActionCtx: ctx,
    operationId,
  });
  const journal =
    readCheckedJournalActionRPC(binding).component.renewalOperations;
  const loaded = await ctx.runQuery(journal.queries.loadAuthorizedOperation, {
    operationId,
  });
  if (!loaded) return stop("operation_not_found");
  const record = readReplayRecord(loaded.recordJSON);
  if (!record) return stop("unsupported_execution_profile");
  const retained = await ctx.runQuery(journal.queries.readOperationStatus, {
    operationId,
  });
  if (!retained) return stop("operation_not_found");
  if (retained.requestBinding !== requestBinding)
    return {
      status: "conflict",
      operationId,
      reason: "request_binding_mismatch",
    };
  const { authorization, logicalOperationId } = JSON.parse(
    loaded.recordJSON,
  ) as {
    authorization: { scope: string; id: string; revision: number };
    logicalOperationId: string;
  };
  const grant: RenewalReplayAuthorization = {
    capability: "renewal_replay_v1",
    stage: record.stage,
    operationId,
    attachmentOperationId:
      record.stage === "configure" ? record.parentAttachment.operationId : null,
    authorizationScope: authorization.scope,
    authorizationId: authorization.id,
    authorizationRevision: authorization.revision,
    logicalOperationId,
    requestBinding,
    expected: preparationOf(record).expected,
  };
  if ((await ctx.runQuery(authorizationQuery, grant)) !== true)
    return stop("not_authorized");
  const reservation = reservationOf(loaded);
  if (!reservation) return stop("never_dispatched");
  const attempt: Attempt = { ctx, journal, record, reservation };
  const { attemptId } = reservation;
  switch (retained.status) {
    case "prepared":
    case "reserved":
      return stop("never_dispatched");
    case "refused":
      return {
        status: "refused",
        operationId,
        attemptId,
        replayed: false,
        refusal: retained.refusal!,
      };
    case "acknowledged":
    case "response_retained":
      // Stripe already answered. Finish the journal without another request.
      try {
        const { request, ...event } = await readEvent(attempt, 2);
        return acknowledged(
          attempt,
          await retainReceipt(attempt, request, responseOf(event)),
          false,
        );
      } catch {
        return {
          status: "unknown",
          operationId,
          attemptId,
          replayed: false,
          reason: "provider_response_unverified",
        };
      }
    case "unknown": {
      // The claim repeats these checks atomically; this avoids useless reads.
      const now = Date.now();
      if (retained.replay.used) return stop("replay_already_used");
      if (now < retained.replay.opensAtMs) return stop("replay_not_open_yet");
      if (now >= retained.replay.closesAtMs)
        return stop("replay_window_closed");
      const client = captureInitialJournalSelection(
        binding,
        ATTACHMENT_API_VERSION,
      ).select() as Stripe;
      return replay(attempt, client, requestBinding);
    }
  }
};
