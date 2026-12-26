import Stripe from "stripe";
import { ATTACHMENT_API_VERSION } from "../attachmentProfile.js";
import { createSelectedRawAcquisition } from "../internal/acquisition/ownedAcquisition.js";
import type { RawReadTransport } from "../internal/acquisition/rawWireSource.js";
import {
  captureConfigureReply,
  configureDiagnostics,
} from "../internal/configure/capture.js";
import { validateOwnedReadMaterial } from "../internal/material/readMaterial.js";
import type { OWNER } from "../internal/originalOwner.js";
import { equal, referenceId } from "../../renewalAggregate/shared.js";
import { prepareRenewalPriceReplacementV2 } from "../../renewalV2/index.js";
import { inspectRenewalScheduleMaterialV2 } from "../../renewalV2/observation.js";
import {
  preparationOf,
  type ReplayRecord,
  type ReplayResponse,
} from "./record.js";

/** One window for the reads and the write. It never extends the original one. */
export function openReplayWindow(milliseconds: number) {
  const wall = Date.now(),
    ns = process.hrtime.bigint(),
    endNs = ns + BigInt(milliseconds) * 1_000_000n;
  const basis = Object.freeze({
    startWallMs: wall,
    startNs: ns,
    workEndWallMs: wall + milliseconds,
    workEndNs: endNs,
    endWallMs: wall + milliseconds,
    endNs,
  });
  const left = () => Number((endNs - process.hrtime.bigint()) / 1_000_000n);
  const sample = () => {
    const wallMs = Date.now();
    return Object.freeze({
      wallMs,
      ns: process.hrtime.bigint(),
      nowSeconds: Math.floor(wallMs / 1000),
      retired: false as const,
    });
  };
  const owner: typeof OWNER = Object.freeze({
    basis,
    sample,
    check: sample,
    subscribe: () => () => {},
    retire: () => {},
  });
  return { left, owner };
}
export type ReplayWindow = ReturnType<typeof openReplayWindow>;

const options = (window: ReplayWindow) => ({
  apiVersion: ATTACHMENT_API_VERSION,
  maxNetworkRetries: 0,
  timeout: Math.max(1, window.left()),
});

type Bundle = {
  wireSubscription: Record<string, unknown>;
  wireTargetPrice: unknown;
  wireBillingCustomer: unknown;
};
/**
 * Stripe counts every new invoice of the customer here, also for unrelated
 * purchases since the original request. No other customer field may differ.
 */
function withRetainedInvoiceCounter(fresh: unknown, retained: unknown) {
  const field = "next_invoice_sequence";
  const before = (retained as Record<string, unknown>)[field],
    now = (fresh as Record<string, unknown>)[field];
  return Number.isSafeInteger(before) &&
    Number.isSafeInteger(now) &&
    Number(now) > Number(before)
    ? { ...(fresh as Record<string, unknown>), [field]: before }
    : fresh;
}
async function matchesRetained(
  record: ReplayRecord,
  bundle: Bundle,
  schedule: Record<string, unknown> | undefined,
  observedAt: number,
) {
  const prepared = await prepareRenewalPriceReplacementV2(
    preparationOf(record),
  );
  const billingCustomer = withRetainedInvoiceCounter(
    bundle.wireBillingCustomer,
    prepared.providerSnapshot.billingCustomer,
  );
  const { schedule: attached } = bundle.wireSubscription;
  // Configure changes only the acknowledged schedule. For attach, any schedule is
  // allowed: the lost request may have created it.
  const scheduleId =
    record.stage === "configure"
      ? record.configureRecord.attachReceipt.scheduleId
      : attached === null
        ? undefined
        : referenceId(attached, "sub_sched", "subscription_schedule");
  validateOwnedReadMaterial(
    {
      apiVersion: record.apiVersion,
      observedAt,
      freshSubscription: bundle.wireSubscription,
      targetPrice: bundle.wireTargetPrice,
      billingCustomer,
    },
    prepared,
    scheduleId,
    { subscription: [], item: [] },
    true,
  );
  if (record.stage === "attach") return true;
  const { configuration } = record.configureRecord;
  if (equal(schedule, configuration.schedule)) return true;
  // Otherwise the lost request must be the change that is already there. The
  // fresh schedule is only compared as if it were the response, never retained.
  const observed = await inspectRenewalScheduleMaterialV2({
    configuration,
    configureReceipt: {
      configuration,
      actualDispatch: record.dispatch,
      providerSnapshot: schedule!,
      transport: { status: 200 },
    },
    reads: {
      schedule,
      subscription: bundle.wireSubscription,
      targetPrice: bundle.wireTargetPrice,
      billingCustomer,
      coupons: [],
    },
  } as Parameters<typeof inspectRenewalScheduleMaterialV2>[0]);
  return observed.predicate === "pending_material_match";
}
/** Reads only. Null means Stripe still holds what the customer approved. */
export async function refusedByProviderState(
  client: Stripe,
  window: ReplayWindow,
  record: ReplayRecord,
): Promise<"provider_read_failed" | "provider_state_changed" | null> {
  let failed = false;
  const transport: RawReadTransport = Object.freeze({
    async rawRequest(method: "GET", path: string) {
      try {
        return await client.rawRequest(
          method,
          path,
          undefined,
          options(window),
        );
      } catch (error) {
        failed = true;
        throw error;
      }
    },
  });
  const reader =
    record.stage === "attach"
      ? createSelectedRawAcquisition(window.owner, transport)
      : createSelectedRawAcquisition(
          window.owner,
          transport,
          record.configureRecord.attachReceipt.scheduleId,
        );
  const read = await reader.acquire(preparationOf(record).expected);
  if (!read.ok)
    return failed || window.left() <= 0
      ? "provider_read_failed"
      : "provider_state_changed";
  const matches = await matchesRetained(
    record,
    read.bundle,
    "schedule" in read ? (read.schedule as Record<string, unknown>) : undefined,
    read.observedAt,
  ).catch(() => false);
  return matches ? null : "provider_state_changed";
}

type Sent =
  | { rejected: ReturnType<typeof configureDiagnostics> }
  /** Null when Stripe answered with something that cannot be retained. */
  | { rejected: null; response: ReplayResponse | null };
/** The retained method, path, payload, version and key, sent exactly once. */
export async function sendRetainedRequest(
  client: Stripe,
  window: ReplayWindow,
  { dispatch }: ReplayRecord,
): Promise<Sent> {
  let reply: unknown;
  try {
    reply = await client.rawRequest(
      dispatch.method,
      dispatch.path,
      dispatch.payload,
      { ...options(window), idempotencyKey: dispatch.key },
    );
  } catch (error) {
    return { rejected: configureDiagnostics(error) };
  }
  try {
    return { rejected: null, response: captureConfigureReply(reply) };
  } catch {
    return { rejected: null, response: null };
  }
}
