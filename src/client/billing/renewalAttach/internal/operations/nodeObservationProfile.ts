import type { Component } from "../../../../helpers.js";
import { supportsAttachmentProfile } from "../../attachmentProfile.js";
import type { ObservationHistorySourceEntry } from "../observation/readerAuthorization.js";
import type { ObservationRecord } from "../observation/types.js";
import type {
  FreshObservationProfile,
  InvoiceObservationProfile,
} from "./sourceOperations.js";
import type {
  WitnessCaptureProfile,
  WitnessReadProfile,
} from "./witnessProfiles.js";

/** Fixed Node/test-mode observation coverage. Hosts supply queries, never coverage. */
function coversObservation(record: ObservationRecord): boolean {
  const subscription = record.originalBundle.wireSubscription;
  return supportsAttachmentProfile({
    profile: record.request.profile,
    livemode: record.configuration.preparation.expected.livemode,
    subscriptionDiscounts: subscription.discounts,
    itemDiscounts: subscription.items.data[0].discounts,
  });
}

const bound = new WeakSet<object>();
/** Only profiles built below pass; equal caller-made objects do not. */
export function isNodeObservationProfile(profile: object): boolean {
  return bound.has(profile);
}
function bind<T extends object>(profile: T): Readonly<T> {
  bound.add(profile);
  return Object.freeze(profile);
}
export type NodeObservationQueries = Readonly<{
  observation: ObservationHistorySourceEntry["authorizationQuery"];
  invoices: InvoiceObservationProfile["authorizationQuery"] | null;
  retain: WitnessCaptureProfile["authorizationQuery"] | null;
  read: WitnessReadProfile["authorizationQuery"] | null;
}>;
/** One invocation's profiles around the fixed coverage and read plans. */
export function bindNodeObservationProfiles(
  component: Component,
  componentScope: string,
  queries: NodeObservationQueries,
) {
  const history = bind<ObservationHistorySourceEntry>({
    component,
    componentScope,
    authorizationQuery: queries.observation,
  });
  const fresh = bind<FreshObservationProfile>({
    historyEntry: history,
    readProfile: "endive-schedule-first-44-v1",
    coversObservation,
  });
  const invoice =
    queries.invoices &&
    bind<InvoiceObservationProfile>({
      freshProfile: fresh,
      readProfile: "endive-pinned-invoices-fence-7-v1",
      authorizationQuery: queries.invoices,
    });
  const witness = (query: NodeObservationQueries["retain"]) =>
    query &&
    bind<WitnessCaptureProfile>({
      freshProfile: fresh,
      invoiceProfile: invoice,
      authorizationQuery: query,
    });
  return Object.freeze({
    history,
    fresh,
    invoice,
    retain: witness(queries.retain),
    read:
      queries.read &&
      bind<WitnessReadProfile>({
        freshProfile: fresh,
        invoiceProfile: invoice,
        authorizationQuery: queries.read,
      }),
  });
}
export type NodeObservationProfiles = ReturnType<
  typeof bindNodeObservationProfiles
>;
