import type { FunctionReference } from "convex/server";

/** Provider scope the host vouches for. The SDK compares it with the retained receipt. */
export type RenewalObservationProviderScope = {
  mode: "platform";
  stripeAccount: null;
  livemode: boolean;
  customerAccountId: string;
  subscriptionId: string;
  /** Null only while the attachment has no retained acknowledgement. */
  scheduleId: string | null;
};
type Grant = {
  /** Must equal the calling identity's `tokenIdentifier`. */
  tokenIdentifier: string;
  authorizationId: string;
  authorizationRevision: number;
  expiresAtMs: number;
};
type HostQuery<
  Args extends Record<string, unknown>,
  Result,
> = FunctionReference<"query", "public" | "internal", Args, Result | null>;
export type RenewalObservationAuthorization = {
  componentScope: string;
  /** The attachment operation. */
  parentOperationId: string;
  /** The configuration operation, or null when the caller supplied none. */
  operationId: string | null;
};
export type RenewalObservationGrant = RenewalObservationAuthorization &
  Grant & { providerScope: RenewalObservationProviderScope };
export type RenewalInvoiceAuthorization = RenewalObservationAuthorization & {
  capability: "renewal_invoice_evidence_v1";
  providerScope: RenewalObservationProviderScope & {
    scheduleId: string;
    customerId: string;
  };
  originalInvoiceId: string;
  currentInvoiceId: string;
};
export type RenewalInvoiceGrant = RenewalInvoiceAuthorization & Grant;
export type RenewalWitnessIdentity = {
  componentScope: string;
  witnessId: string;
  parentOperationId: string;
  operationId: string;
};
export type RenewalWitnessScope = {
  identity: RenewalWitnessIdentity;
  providerScope: RenewalInvoiceAuthorization["providerScope"];
  configureRequestBinding: string;
  observedItemId: string;
  nativePeriod: { start: number; end: number };
};
export type RenewalWitnessRetentionAuthorization = {
  capability: "renewal_witness_retain_v1";
  scope: RenewalWitnessScope;
};
export type RenewalWitnessRetentionGrant =
  RenewalWitnessRetentionAuthorization & Grant;
export type RenewalWitnessReadAuthorization = {
  capability: "renewal_witness_read_v1";
  identity: RenewalWitnessIdentity;
};
export type RenewalWitnessReadGrant = Grant & {
  capability: "renewal_witness_read_v1";
  scope: RenewalWitnessScope;
  witnessRowId: string;
  payloadBinding: string;
};

export type ObserveRenewalPriceReplacementOptions = {
  attachmentOperationId: string;
  /** Supply it as soon as a configuration operation exists. */
  configurationOperationId?: string;
  /** Stable host name for this component installation. */
  componentScope: string;
  observationQuery: HostQuery<
    RenewalObservationAuthorization,
    RenewalObservationGrant
  >;
  invoiceQuery: HostQuery<RenewalInvoiceAuthorization, RenewalInvoiceGrant>;
  /** Retain immutable evidence if, and only if, the replacement is effective. */
  retainWitness?: {
    witnessId: string;
    retentionQuery: HostQuery<
      RenewalWitnessRetentionAuthorization,
      RenewalWitnessRetentionGrant
    >;
  };
};
export type RenewalObservationRefusalReason =
  | "test_mode_key_required"
  | "not_authorized"
  | "authorization_changed"
  | "authorization_scope_mismatch"
  | "operation_not_found"
  | "unsupported_execution_profile";
type Refused = {
  status: "refused";
  attachmentOperationId: string;
  reason: RenewalObservationRefusalReason;
};
type Unavailable = {
  status: "unknown";
  attachmentOperationId: string;
  reason: "observation_deadline_exceeded" | "observation_unavailable";
};
/** Retained identities of the replacement, never values inferred from the clock. */
export type RenewalReplacementIdentity = {
  attachmentOperationId: string;
  configurationOperationId: string | null;
  subscriptionId: string;
  scheduleId: string | null;
  originalPriceId: string;
  targetPriceId: string;
  /** Unix seconds: the paid period end where the target price starts. */
  effectivePeriodBoundary: number;
  /** Unix seconds of the last provider read. */
  observedAt: number;
};
export type RenewalWitnessRetention =
  | {
      status: "retained";
      witnessRowId: string;
      payloadBinding: string;
      scope: RenewalWitnessScope;
    }
  | { status: "conflict"; reason: "identity_changed" }
  | {
      status: "not_retained";
      /** Evidence is stored only for an attempted configuration operation. */
      reason: "not_effective" | "configuration_not_attempted";
    };
export type RenewalProviderDiagnostics = {
  type?: string;
  code?: string;
  requestId?: string;
  statusCode?: number;
};
type Observed = RenewalReplacementIdentity & {
  /** Present only when the caller asked for retention. */
  witness?: RenewalWitnessRetention;
};
export type ObserveRenewalPriceReplacementResult =
  | (Observed & { status: "none" | "attached_incomplete" | "pending" })
  | (Observed & {
      status: "effective";
      observedItemId: string;
      nativePeriod: { start: number; end: number };
    })
  | (Observed & {
      status: "unknown" | "conflict";
      reason: string;
      /** Raw schedule status when it was read, such as `canceled` or `released`. */
      scheduleStatus: string | null;
      diagnostics?: RenewalProviderDiagnostics;
    })
  | Unavailable
  | Refused;

export type ReadRenewalWitnessOptions = {
  attachmentOperationId: string;
  configurationOperationId: string;
  componentScope: string;
  witnessId: string;
  observationQuery: ObserveRenewalPriceReplacementOptions["observationQuery"];
  witnessQuery: HostQuery<
    RenewalWitnessReadAuthorization,
    RenewalWitnessReadGrant
  >;
};
export type ReadRenewalWitnessResult =
  | (RenewalReplacementIdentity & {
      status: "retained";
      /** The state observed at `observedAt`, not the current provider state. */
      observedStatus: "effective";
      witnessId: string;
      witnessRowId: string;
      payloadBinding: string;
      observedItemId: string;
      nativePeriod: { start: number; end: number };
    })
  | Unavailable
  | Refused;
