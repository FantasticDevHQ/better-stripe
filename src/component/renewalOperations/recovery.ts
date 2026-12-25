import type { Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel.js";
import type { QueryCtx } from "../_generated/server.js";
import {
  renewalReplayWindow,
  type RenewalReplayPolicy,
} from "../../shared/renewalReplay.js";
import {
  currentReservation,
  eventChain,
  validateV2KnownAcknowledgement,
} from "./helpers.js";
import { readCheckedOperation } from "./operationContext.js";
import type { operationStatusResult } from "./schema.js";

type Status = NonNullable<Infer<typeof operationStatusResult>>;
type Outcome = Pick<Status, "status" | "refusal">;

function conflict(): never {
  throw Error("RENEWAL_JOURNAL_CONFLICT");
}
function outcomeOf(
  row: Doc<"renewalOperations">,
  attemptId: Id<"renewalOperationAttempts"> | null,
  head: number,
  acknowledged: boolean,
): Outcome {
  for (const retained of [row.providerRefusal, row.replay])
    if (retained && retained.attemptId !== attemptId) conflict();
  if (row.providerRefusal) {
    // A refused write has a dispatch and can never also have a response.
    if (head !== 1) conflict();
    return { status: "refused", refusal: row.providerRefusal.diagnostics };
  }
  if (row.replay && head === 0) conflict();
  const status = acknowledged
    ? "acknowledged"
    : attemptId === null
      ? "prepared"
      : head === 0
        ? "reserved"
        : head === 1
          ? "unknown"
          : "response_retained";
  return { status, refusal: null };
}
/** The retained outcome after full source, attempt, event and receipt checks. */
export async function readRetainedOutcome(
  ctx: Pick<QueryCtx, "db">,
  row: Doc<"renewalOperations">,
) {
  const full = await readCheckedOperation(ctx, row);
  // Earlier internal records have no timing policy and are never replayable.
  if (!("recordVersion" in full)) conflict();
  const reservation = await currentReservation(ctx, row, full);
  const events = reservation ? await eventChain(ctx, reservation) : [];
  const known = reservation
    ? await validateV2KnownAcknowledgement(ctx, row, full, reservation, events)
    : null;
  const record = JSON.parse(full.json) as {
    stage: "attach" | "configure";
    timingPolicy: RenewalReplayPolicy;
  };
  const attemptId = reservation?.attemptId ?? null;
  return {
    operationId: row._id,
    stage: record.stage,
    requestBinding: full.requestBinding,
    attemptId,
    ...outcomeOf(row, attemptId, events.length, known !== null),
    replay: {
      used: row.replay !== undefined,
      ...renewalReplayWindow(record.timingPolicy),
    },
  };
}
