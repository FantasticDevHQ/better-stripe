import { types } from "node:util";
import {
  getFunctionAddress,
  type GenericActionCtx,
  type GenericDataModel,
} from "convex/server";
import { COMPILED_OBSERVATION_HISTORY_ENTRIES } from "../operations/sourceOperations.js";
import { isNodeObservationProfile } from "../operations/nodeObservationProfile.js";
import {
  readMaintainedRootComponent,
  captureMaintainedJournalBinding,
  readCheckedJournalActionRPC,
} from "../producer/classOwnedActionRoot.js";
import { closed, freeze } from "../c10/ownData.js";
import {
  object,
  matchConfigureDATA,
} from "../producer/configureJournalData.js";
import { captureRetainedObservationHistory } from "./history.js";
import {
  captureRetainedAttachmentHistory,
  isUnattemptedConfiguration,
  readUnattachedOperation,
  type UnattachedOperation,
} from "./attachmentHistory.js";
import {
  readerNeed as need,
  readerText as text,
  readerStop,
  refusing,
  captureReaderAuthorization,
  createObservationReaderLifetime,
  captureReaderQueryDATA,
} from "./readerAuthorization.js";

import type { ObservationHistorySourceEntry } from "./readerAuthorization.js";
type CapturedHistory = Readonly<{
  history:
    | Awaited<ReturnType<typeof captureRetainedObservationHistory>>
    | Awaited<ReturnType<typeof captureRetainedAttachmentHistory>>;
  authorization: ReturnType<typeof captureReaderAuthorization>;
}>;
export interface ObservationInvocationState {
  readonly binding: object;
  readonly historyEntry: ObservationHistorySourceEntry;
  readonly startedAt: Readonly<{ wallMs: number; ns: bigint }>;
  guard(): void;
  check(): { wallMs: number; ns: bigint };
  close(): void;
  owned<T>(work: () => T | PromiseLike<T>, extra?: () => void): Promise<T>;
  /** Null once an attachment acknowledgement exists; then captureHistory applies. */
  captureUnattached(): Promise<UnattachedOperation | null>;
  captureHistory(): Promise<CapturedHistory>;
  authorizeUnchanged(): Promise<ReturnType<typeof captureReaderAuthorization>>;
  readCaptured(): CapturedHistory;
}
const invocations = new WeakMap<object, ObservationInvocationState>();
/** Cleanup does not need a still-valid context and cannot mint or read authority. */
export function closeObservationInvocation(token: unknown): void {
  if (token !== null && typeof token === "object")
    invocations.get(token)?.close();
}
/** Actual private invocation identity only. DATA cannot register a grant. */
export function readObservationInvocation(
  token: unknown,
): ObservationInvocationState {
  need(token !== null && typeof token === "object");
  const state = invocations.get(token);
  need(state);
  state.guard();
  return state;
}

/** One fresh lifetime and actual class/Action binding, shared by private wrappers. */
export async function captureObservationInvocation(
  actualRoot: object,
  raw: unknown,
) {
  need(arguments.length === 2);
  if (COMPILED_OBSERVATION_HISTORY_ENTRIES.length === 0) readerStop();
  return openObservationInvocation(actualRoot, raw, null);
}
/** Public Node path. The entry comes from the fixed Source profile, not the raw input. */
export async function captureNodeObservationInvocation(
  actualRoot: object,
  raw: unknown,
  entry: ObservationHistorySourceEntry,
) {
  need(isNodeObservationProfile(entry));
  return openObservationInvocation(actualRoot, raw, entry);
}
function compiledEntry(component: ObservationHistorySourceEntry["component"]) {
  const matches = COMPILED_OBSERVATION_HISTORY_ENTRIES.filter(
    (e) => e.component === component,
  );
  need(matches.length === 1);
  return matches[0];
}
async function openObservationInvocation(
  actualRoot: object,
  raw: unknown,
  nodeEntry: ObservationHistorySourceEntry | null,
) {
  const component = readMaintainedRootComponent(actualRoot);
  const entry = nodeEntry ?? compiledEntry(component);
  need(entry.component === component);
  closed(entry, ["component", "componentScope", "authorizationQuery"]);
  need(Object.isFrozen(entry));
  need(!types.isProxy(raw));
  const input = closed(raw, [
    "actualActionCtx",
    "operationId",
    "parentOperationId",
  ]);
  const args = freeze({
    componentScope: text(entry.componentScope),
    operationId:
      nodeEntry && input.operationId === null ? null : text(input.operationId),
    parentOperationId: text(input.parentOperationId),
  });
  const journalOperationId = args.operationId ?? args.parentOperationId;
  need(args.operationId !== args.parentOperationId);
  need(
    input.actualActionCtx &&
      typeof input.actualActionCtx === "object" &&
      !types.isProxy(input.actualActionCtx),
  );
  const ctx = input.actualActionCtx as GenericActionCtx<GenericDataModel>;
  const auth = ctx.auth,
    getIdentity = auth?.getUserIdentity;
  need(
    auth &&
      !types.isProxy(auth) &&
      typeof getIdentity === "function" &&
      !types.isProxy(getIdentity),
  );
  const captured = {
    query: ctx.runQuery,
    mutation: ctx.runMutation,
    meta: ctx.meta,
    metadata: ctx.meta?.getFunctionMetadata,
  };
  const q = component.renewalOperations.queries;
  const references = () => {
    const current = component.renewalOperations.queries;
    return [
      current.loadAuthorizedOperation,
      current.readAttempt,
      current.readStageEvent,
      current.readProviderAcknowledgement,
    ];
  };
  const refs = {
    load: q.loadAuthorizedOperation,
    attempt: q.readAttempt,
    event: q.readStageEvent,
    acknowledgement: q.readProviderAcknowledgement,
  };
  const addresses = references().map((ref) =>
    JSON.stringify(getFunctionAddress(ref)),
  );
  const authAddress = JSON.stringify(
    getFunctionAddress(entry.authorizationQuery),
  );
  const lifetime = createObservationReaderLifetime();
  let binding: object | null = null;
  let authorizedUntil: number | null = null;
  function guard() {
    if (authorizedUntil !== null)
      need(lifetime.check().wallMs < authorizedUntil);
    need(readMaintainedRootComponent(actualRoot) === component);
    need(nodeEntry || compiledEntry(component) === entry);
    need(
      ctx.auth === auth &&
        auth.getUserIdentity === getIdentity &&
        ctx.runQuery === captured.query &&
        ctx.runMutation === captured.mutation &&
        ctx.meta === captured.meta &&
        ctx.meta.getFunctionMetadata === captured.metadata,
    );
    need(
      JSON.stringify(getFunctionAddress(entry.authorizationQuery)) ===
        authAddress,
    );
    references().forEach((ref, index) =>
      need(JSON.stringify(getFunctionAddress(ref)) === addresses[index]),
    );
    if (binding) {
      const rpc = readCheckedJournalActionRPC(binding);
      need(
        rpc.receiver === ctx &&
          rpc.component === component &&
          rpc.operationId === journalOperationId &&
          rpc.runQuery === captured.query &&
          rpc.runMutation === captured.mutation,
      );
    }
  }
  const owned = <T>(work: () => T | PromiseLike<T>) =>
    lifetime.owned(work, guard);
  try {
    binding = await owned(() =>
      captureMaintainedJournalBinding(actualRoot, {
        actualActionCtx: ctx,
        operationId: journalOperationId,
      }),
    );
    guard();
  } catch (error) {
    lifetime.close();
    throw error;
  }
  async function authorize() {
    const who = await owned(() => getIdentity.call(auth));
    const tokenIdentifier = refusing("not_authorized", () => {
      need(who && !types.isProxy(who));
      const token = Object.getOwnPropertyDescriptor(who, "tokenIdentifier");
      need(token && token.enumerable && "value" in token);
      return text(token.value, 2048);
    });
    const reply: unknown = await owned(() =>
      captured.query.call(ctx, entry.authorizationQuery, args),
    );
    const now = lifetime.check().wallMs;
    return refusing("not_authorized", () =>
      captureReaderAuthorization(reply, args, tokenIdentifier, now),
    );
  }
  async function loadOperation(operationId: string): Promise<unknown> {
    const operation: unknown = captureReaderQueryDATA(
      await owned(() => captured.query.call(ctx, refs.load, { operationId })),
    );
    refusing("operation_not_found", () => object(operation));
    return operation;
  }
  async function stage(operationId: string, loaded?: unknown) {
    const operation = loaded ?? (await loadOperation(operationId));
    const load = object(operation),
      active = object(load.activeAttempt);
    const attemptId = text(active.attemptId);
    const attempt: unknown = captureReaderQueryDATA(
      await owned(() =>
        captured.query.call(ctx, refs.attempt, { operationId, attemptId }),
      ),
    );
    const manifest = closed(attempt, ["reservation", "events"]);
    need(Array.isArray(manifest.events) && manifest.events.length <= 3);
    const count = manifest.events.length;
    const events = [];
    for (let index = 0; index < count; index++) {
      const sequence: 1 | 2 | 3 = index === 0 ? 1 : index === 1 ? 2 : 3;
      events.push(
        captureReaderQueryDATA(
          await owned(() =>
            captured.query.call(ctx, refs.event, {
              operationId,
              attemptId,
              sequence,
            }),
          ),
        ),
      );
    }
    const acknowledgement: unknown = captureReaderQueryDATA(
      await owned(() =>
        captured.query.call(ctx, refs.acknowledgement, { operationId }),
      ),
    );
    return { operation, attempt, events, acknowledgement };
  }
  let capturedHistory: CapturedHistory | null = null;
  let granted: Awaited<ReturnType<typeof authorize>> | null = null;
  let loadedAttachment: unknown;
  let used = false;
  async function grant() {
    if (granted) return granted;
    granted = await authorize();
    authorizedUntil = granted.expiresAtMs;
    return granted;
  }
  /** No receipt means no owned schedule; the caller must not go looking for one. */
  async function captureUnattached() {
    need(nodeEntry && !used && args.operationId === null);
    const authorization = await grant();
    const load = await loadOperation(args.parentOperationId);
    const acknowledged: unknown = await owned(() =>
      captured.query.call(ctx, refs.acknowledgement, {
        operationId: args.parentOperationId,
      }),
    );
    if (acknowledged !== null) {
      loadedAttachment = load;
      return null;
    }
    used = true;
    const unattached = refusing("unsupported_execution_profile", () =>
      readUnattachedOperation(load, args.parentOperationId),
    );
    refusing("authorization_scope_mismatch", () =>
      matchConfigureDATA(authorization.providerScope, {
        mode: "platform",
        stripeAccount: null,
        livemode: unattached.expected.livemode,
        customerAccountId: unattached.expected.customerAccountId,
        subscriptionId: unattached.expected.subscriptionId,
        scheduleId: null,
      }),
    );
    return unattached;
  }
  async function captureHistory(): Promise<CapturedHistory> {
    need(!used);
    used = true;
    lifetime.check();
    guard();
    const authorization = await grant();
    const parent = await stage(args.parentOperationId, loadedAttachment);
    const loadedConfigure =
      nodeEntry && args.operationId !== null
        ? await loadOperation(args.operationId)
        : undefined;
    const attachmentOnly =
      args.operationId === null ||
      (loadedConfigure !== undefined &&
        isUnattemptedConfiguration(loadedConfigure, args.parentOperationId));
    const configure = attachmentOnly
      ? null
      : await stage(text(args.operationId), loadedConfigure);
    const history = await owned<CapturedHistory["history"]>(() =>
      configure
        ? captureRetainedObservationHistory({ parent, configure })
        : captureRetainedAttachmentHistory(parent),
    );
    const receipt = history.attachmentReceipt;
    refusing("authorization_scope_mismatch", () =>
      matchConfigureDATA(authorization.providerScope, {
        mode: "platform",
        stripeAccount: null,
        livemode: receipt.livemode,
        customerAccountId: receipt.customerAccountId,
        subscriptionId: receipt.subscriptionId,
        scheduleId: receipt.scheduleId,
      }),
    );
    capturedHistory = Object.freeze({ history, authorization });
    return capturedHistory;
  }
  async function authorizeUnchanged() {
    need(granted);
    const initial = granted,
      final = await authorize();
    refusing("authorization_changed", () => matchConfigureDATA(final, initial));
    need(lifetime.check().wallMs < initial.expiresAtMs);
    guard();
    return final;
  }
  need(binding);
  const token = Object.freeze({});
  invocations.set(
    token,
    Object.freeze({
      binding,
      historyEntry: entry,
      startedAt: lifetime.startedAt,
      guard() {
        lifetime.check();
        guard();
      },
      check: lifetime.check,
      close: lifetime.close,
      owned<T>(work: () => T | PromiseLike<T>, extra?: () => void) {
        return lifetime.owned(work, () => {
          guard();
          extra?.();
        });
      },
      captureUnattached,
      captureHistory,
      authorizeUnchanged,
      readCaptured() {
        lifetime.check();
        guard();
        need(capturedHistory);
        return capturedHistory;
      },
    }),
  );
  return token;
}
