# Webhooks and triggers

## How an event reaches your app

There are three layers. An event has to pass the first one to reach the others.

1. **Subscription.** Stripe only sends the events selected on your endpoint.
   `setupEventDestination` selects `BETTER_STRIPE_WEBHOOK_EVENTS` by default. Pass
   `enabledEvents` to
   [receive any other Stripe event](#receive-other-stripe-events). After an upgrade,
   [add new events to existing endpoints](#adding-new-events-to-an-existing-endpoint).
2. **Mirrored tables.** For most default events the component updates its own
   tables, so you can query current state without calling Stripe.
   [Ordering rules](#supported-events) stop a late event from undoing newer state.
   Your [sync triggers](#synctriggers) run in the same transaction through
   `syncWebhook`, and [async hooks](#asynchooks) run afterwards.
3. **Forwarding.** Every verified event also goes to your `onEvent` and
   `events[type]` callbacks, whether or not it updated a table. For
   **passthrough** events this is the only thing that happens: the component
   verifies the signature, records the event so a repeat delivery is skipped, and
   calls you. Use [`retryOnHookError`](#required-v1-hook-delivery) when a callback
   must succeed.

The [event reference](#supported-events) shows which events are mirrored and which
are passthrough.

## Webhook API

### registerRoutes

Register the webhook endpoint on your Convex HTTP router:

```typescript
import { stripe } from "./stripe"; // Your configured BetterStripe instance.

stripe.registerRoutes(http, {
  webhookPath: "/stripe/webhook", // Default path
  stripeSecretKey: process.env.STRIPE_SECRET_KEY,
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  webhookSecretV2: process.env.STRIPE_WEBHOOK_SECRET_V2, // For V2 thin events
  webhooks: internal.stripe, // The { syncWebhook, asyncWebhook } pair from webhookHandlers()
  events: { ... }, // Optional per-event handlers (advanced)
  onEvent: (ctx, event) => { ... }, // Optional catch-all handler (advanced)
});
```

### Webhook Setup

Stripe event destinations come in two flavors that cannot be mixed:

- **Snapshot** (`event_payload: 'snapshot'`) — V1 events include the full object in the payload. Used for payments, subscriptions, invoices, products, and payouts.
- **Thin** (`event_payload: 'thin'`) — V2 events include only the event type and object reference. The handler fetches the full object from the Stripe API. Used for Connect account lifecycle events.

You need **two** event destinations pointing to the same webhook URL, each with its own signing secret.

#### Programmatic setup

Use `setupEventDestination()` to create or update destinations:

```typescript
// Create V1 snapshot destination
const v1 = await stripe.setupEventDestination(ctx, {
  url: webhookUrl,
  eventPayload: "snapshot",
});

// Create V2 thin destination
const v2 = await stripe.setupEventDestination(ctx, {
  url: webhookUrl,
  eventPayload: "thin",
});
```

The method finds an existing destination matching URL and payload type and
updates its events, or creates a new one. It rejects incompatible existing
snapshot versions and customer-preview event scopes instead of silently
migrating them. Preserve the original destination and signing secret until its
explicit replacement is configured. See [preview webhook migration](accounts-v2-preview.md).

#### Adding new events to an existing endpoint

Updating the package does not change an endpoint that already exists at Stripe.
When a release adds events, such as `checkout.session.expired`, deploy the new
version first, then add the events to each environment's snapshot endpoint:

- **Created with `setupEventDestination`:** run the same call again. It updates
  the existing destination in place and keeps its signing secret. The event list
  is replaced, so if you pass your own `enabledEvents`, add the new events there.
- **Created with `createWebhookEndpoint`:** run it again only if you can replace
  the signing secret. It deletes the endpoint and creates a new one, so store the
  returned `secret` as `STRIPE_WEBHOOK_SECRET`. To keep the secret, use the
  Dashboard instead.
- **Created in the Dashboard:** edit the endpoint and select the events.

The default snapshot destination receives your own account's events only. If you
create Checkout Sessions directly on connected accounts, also add the events to
the endpoint that listens to connected accounts. Events that happened before the
endpoint was updated are not sent again.

#### Receive other Stripe events

The handler forwards any verified event, not only the defaults. Add the events you
need to the default list and handle them in `events` or `onEvent`:

```ts
await stripe.setupEventDestination(ctx, {
  url: webhookUrl,
  eventPayload: "snapshot",
  enabledEvents: [...BETTER_STRIPE_WEBHOOK_EVENTS, "customer.updated"],
});

stripe.registerRoutes(http, {
  // ...
  events: {
    "customer.updated": async (ctx, event) => {
      // Your own handling.
    },
  },
});
```

`enabledEvents` replaces the whole list, so keep the defaults in it: the component
needs them to keep its tables current.

The instance method `stripe.registerRoutes` inherits the configured SDK key and
API version. Standalone `registerRoutes(http, components.betterStripe, config)`
remains available; supply the same `stripeApiVersion` explicitly for a preview client.

#### Admin UI setup

The example app includes an `/admin/setup` page that handles webhook creation, env var verification, demo data seeding, and Stripe data syncing — all from the browser.

#### Event constants

```typescript
import {
  BETTER_STRIPE_WEBHOOK_EVENTS, // Default V1 snapshot event names
  BETTER_STRIPE_PASSTHROUGH_EVENTS, // The subset that is only forwarded to your callbacks
  BETTER_STRIPE_V2_WEBHOOK_EVENTS, // Default Connect V2 thin event names
  ALL_BETTER_STRIPE_EVENTS, // Combined defaults, not every optional event handler
} from "@fantastic.dev/better-stripe";
```

Customer-only preview clients select `BETTER_STRIPE_CUSTOMER_ACCOUNT_EVENTS`
for their default thin destination instead of the Connect list. Metered billing
also handles `v1.billing.meter.error_report_triggered` and
`v1.billing.meter.no_meter_found` as signed thin events. Those names are not in
`ALL_BETTER_STRIPE_EVENTS`; configure them explicitly as described in
[asynchronous metering errors](usage-delivery.md#receive-asynchronous-native-validation-errors).

### Event Processing

Records synced from Stripe objects without `userId` metadata are stored unattributed (`userId: ""`) and are not returned by user-scoped queries.

The webhook handler processes events through these steps:

1. Verify Stripe signature
2. Record the event in the `webhookEvents` ledger by `stripeEventId`. If the event was already seen and is `processed`, `ignored`, or still within its processing lease, return 200 immediately. A stale processing lease can be retried. If the previous delivery `failed` (its writes rolled back), the ledger row is reset and the event is reprocessed on Stripe's retry.
3. Upsert the component-owned domain table. When `webhooks` is configured, the upsert runs through `syncWebhook` — an internal mutation that performs the upsert **and** the sync trigger in the same transaction.
4. On failure, mark the ledger row `failed` and return 500 so Stripe retries; otherwise mark it `processed`
5. Schedule the matching `after*` async hook via `ctx.scheduler` (separate action)

### Required V1 hook delivery

By default, `onEvent` and `events[type]` callbacks are best-effort.
For selected verified V1 events, `retryOnHookError(event)` can require them to
succeed before acknowledgment:

```ts
retryOnHookError: (event) => event.type === "checkout.session.completed",
```

For that selection, component processing commits first; the callbacks run before
the event is marked processed. Callback failures return 500 and permit redelivery.
A concurrent in-flight delivery returns 503, and a failed reservation/completion
also returns 500. An abandoned processing lease becomes retryable after ten
minutes. Sync triggers and callbacks must remain idempotent by `event.id` or a
durable business key because they can run again after partial success.

Unselected callbacks, V2 hooks and scheduled `asyncWebhook` hooks keep best-effort
acknowledgment behavior. Required fulfillment belongs in the selected V1
`onEvent`/`events` path, not a scheduled hook. Refund synchronization independently
requires ledger success even without an application retry selector. See
[the migration contract](../MIGRATION.md#remove-local-consumer-patches).

### Ledger-Based Deduplication

The component maintains a `webhookEvents` table that tracks every event by its Stripe event ID. This provides:

- **Replay protection** -- duplicate events are detected and skipped
- **Retry recovery** -- events whose processing failed (and rolled back) are reprocessed when Stripe retries, instead of deduplicating forever
- **Crash recovery** -- if a delivery dies mid-processing (timeout, restart), the `processing` row goes stale after 10 minutes and the event is reprocessed on Stripe's next retry instead of deduplicating forever
- **Failure tracking** -- failed events are marked with status and error message
- **Observability** -- every event is recorded, including passthrough and unsupported types

Rows are kept until you prune them; see [Ledger retention](#ledger-retention).

### Ledger retention

Every delivery writes one `webhookEvents` row: `stripeEventId`, `eventType`,
`livemode`, `processedAt`, `status` (`processing`, `processed`, `failed` or
`ignored`) and, for failures, `lastError`. Rows are small, but the table grows
by one row per Stripe event forever unless you prune it.

`stripe.pruneWebhookEvents(ctx, { olderThanMs?, limit? })` deletes one bounded
batch of rows in a terminal state (`processed`, `ignored`, `failed`) whose
`processedAt` is older than the retention window, and returns
`{ deleted, hasMore }`. It reads through an index on status and time, never a
table scan, and it never deletes `processing` rows.

| Option        | Default | Bounds                                 |
| ------------- | ------- | -------------------------------------- |
| `olderThanMs` | 30 days | Minimum 3 days; a smaller value throws |
| `limit`       | 500     | Clamped to 1,000 rows per call         |

The three-day floor exists because the ledger is the replay guard. Stripe
retries an undelivered event for up to three days, so a row deleted sooner
could let a late retry of an already-processed event run a second time.
Pruning a `failed` row is safe: a failed event is reprocessed on retry whether
or not its row still exists. Keep a longer window if you use the ledger for
support or audit lookups.

Schedule it from the host app. One call is one transaction, so loop while
`hasMore` with an upper bound:

```ts
// convex/webhookLedger/actions.ts
import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { stripe } from "../stripe/helpers";

const MAX_BATCHES = 10;

export const prune = internalAction({
  args: {},
  returns: v.object({ deleted: v.number(), hasMore: v.boolean() }),
  handler: async (ctx): Promise<{ deleted: number; hasMore: boolean }> => {
    let deleted = 0;
    let hasMore = true;
    for (let batch = 0; batch < MAX_BATCHES && hasMore; batch++) {
      const result = await stripe.pruneWebhookEvents(ctx);
      deleted += result.deleted;
      hasMore = result.hasMore;
    }
    return { deleted, hasMore };
  },
});
```

```ts
// convex/crons.ts
crons.daily(
  "prune webhook event ledger",
  { hourUTC: 4, minuteUTC: 15 },
  internal.webhookLedger.actions.prune,
  {},
);
```

A backlog larger than one run drains over the following runs. The component
does not schedule pruning itself; without this cron the ledger is kept forever.

### Event ordering

Stripe does not guarantee delivery order, and a retried event can arrive long
after newer ones. What the component does about it depends on the object:

- **Subscriptions are protected by event time.** Each `subscriptions` row
  stores `lastEventCreated`, the `created` timestamp (epoch seconds) of the
  newest webhook event applied to it. A `customer.subscription.*` event older
  than that watermark is skipped: the row is not written, no
  `triggers.subscription.*` callback runs, one informational line is logged,
  and the event is still marked `processed` in the ledger and acknowledged with
  a 200. A late `customer.subscription.updated` can therefore no longer
  reactivate a subscription that `customer.subscription.deleted` already
  canceled.
- **A finished checkout session stays finished.** A stored `complete` session is
  never changed to `expired` or `open`, and an `expired` session is never
  reopened. A late write only fills in fields the row does not have yet. The same
  rule applies to a direct `upsertCheckoutSession` call.
- **Money-moving invoice and payment steps re-fetch from Stripe.** Platform-fee
  collection and split transfers read the current invoice, PaymentIntent or
  charge from Stripe before acting and guard with idempotency markers, so a
  stale or replayed snapshot cannot collect or transfer twice.
- **Finished invoices and payments stay finished.** A `paid` or `void` invoice, and
  a `succeeded` or `canceled` payment, is never moved back by a late event. An
  `uncollectible` invoice can still become `paid` or `void`. The late event runs no
  sync trigger. Before a final status, the last delivery wins, so read the object
  from Stripe if you need the exact state of an unfinished invoice or payment.
- **Deleted products and prices stay deleted.** An event from before the deletion
  does not reactivate the row.
- **Accounts V2 thin events** carry no state at all; the component always
  fetches the latest account.

Limits to be aware of:

- Stripe event timestamps have one-second granularity. Two subscription events
  created in the same second are applied in arrival order, with one exception:
  a row that is already `canceled` is not overwritten by a non-canceled event
  from the same second, so the terminal state wins ties.
- Writes that do not come from a webhook (the client's subscription methods
  after a Stripe API call, `syncAllSubscriptions`, a direct `upsertSubscription`)
  carry no event time. They always apply and leave the stored watermark
  unchanged.
- Rows written before this protection existed have no watermark; the first
  webhook event applied to them sets it.
- The skip covers the component table write and sync triggers. `onEvent`/`events`
  callbacks still receive every verified event, and `after*` async hooks read
  the committed document, so they observe the current state rather than the
  stale payload.

### Supported Events

**Accounts V2 (thin events -- component fetches latest state, requires V2 event destination):**

- `v2.core.account.created`, `.updated`
- `v2.core.account[identity].updated`
- `v2.core.account[requirements].updated`
- `v2.core.account[configuration.merchant].updated`, `.capability_status_updated`
- `v2.core.account[configuration.customer].updated`
- `v2.core.account[configuration.recipient].updated`
- `v2.core.account[defaults].updated`
- `v2.core.account_person.created`, `.updated`
- `v2.core.account_link.returned`

**V1 snapshot events (payload contains the full object).** These are the defaults in
`BETTER_STRIPE_WEBHOOK_EVENTS`. All of them are also forwarded to `onEvent` and
`events[type]`.

| Event                                      | Updates               | Notes                                                                                                                                         |
| ------------------------------------------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkout.session.completed`               | `checkoutSessions`    | Payment checkouts also store their line items on the linked payment. They are read from Stripe, so the key needs Checkout Session read access |
| `checkout.session.expired`                 | `checkoutSessions`    | Sets `expired`; see [Expired checkout sessions](#expired-checkout-sessions)                                                                   |
| `checkout.session.async_payment_succeeded` | `checkoutSessions`    | Sets `paymentStatus: "paid"`; see [Delayed payment methods](#delayed-payment-methods)                                                         |
| `checkout.session.async_payment_failed`    | `checkoutSessions`    | Keeps `paymentStatus: "unpaid"`                                                                                                               |
| `customer.subscription.created`            | `subscriptions`       |                                                                                                                                               |
| `customer.subscription.updated`            | `subscriptions`       |                                                                                                                                               |
| `customer.subscription.deleted`            | `subscriptions`       | Sets `canceled`                                                                                                                               |
| `customer.subscription.trial_will_end`     | `subscriptions`       |                                                                                                                                               |
| `customer.subscription.paused`             | `subscriptions`       | A trial ended without a payment method; sets `paused`                                                                                         |
| `customer.subscription.resumed`            | `subscriptions`       |                                                                                                                                               |
| `invoice.created`                          | `invoices`            | Also applies fixed or tiered platform fees and the statement descriptor                                                                       |
| `invoice.finalized`                        | `invoices`            |                                                                                                                                               |
| `invoice.paid`                             | `invoices`            | Also collects first-invoice fees and pays split recipients                                                                                    |
| `invoice.payment_failed`                   | `invoices`            |                                                                                                                                               |
| `invoice.payment_action_required`          | `invoices`            | The customer must authenticate the payment                                                                                                    |
| `invoice.voided`                           | `invoices`            | Sets `void`                                                                                                                                   |
| `invoice.marked_uncollectible`             | `invoices`            | Sets `uncollectible`                                                                                                                          |
| `payment_intent.succeeded`                 | `payments`            | Also collects per-charge fees and pays split recipients                                                                                       |
| `payment_intent.payment_failed`            | `payments`            |                                                                                                                                               |
| `payment_intent.canceled`                  | `payments`            |                                                                                                                                               |
| `payment_intent.requires_action`           | `payments`            | See [Payments in progress](#payments-in-progress)                                                                                             |
| `payment_intent.processing`                | `payments`            | See [Payments in progress](#payments-in-progress)                                                                                             |
| `payout.created`                           | `payouts`             |                                                                                                                                               |
| `payout.updated`                           | `payouts`             |                                                                                                                                               |
| `payout.paid`                              | `payouts`             |                                                                                                                                               |
| `payout.failed`                            | `payouts`             |                                                                                                                                               |
| `payout.canceled`                          | `payouts`             |                                                                                                                                               |
| `refund.created`                           | `refunds`, `payments` |                                                                                                                                               |
| `refund.updated`                           | `refunds`, `payments` |                                                                                                                                               |
| `refund.failed`                            | `refunds`, `payments` |                                                                                                                                               |
| `application_fee.refunded`                 | `payments`            | Keeps `feeCollectedAmount` and `feeRefundedAmount` accurate                                                                                   |
| `charge.dispute.created`                   | `disputes`            |                                                                                                                                               |
| `charge.dispute.updated`                   | `disputes`            |                                                                                                                                               |
| `charge.dispute.closed`                    | `disputes`            |                                                                                                                                               |
| `charge.dispute.funds_withdrawn`           | `disputes`            |                                                                                                                                               |
| `charge.dispute.funds_reinstated`          | `disputes`            |                                                                                                                                               |
| `product.created`                          | `products`            |                                                                                                                                               |
| `product.updated`                          | `products`            |                                                                                                                                               |
| `product.deleted`                          | `products`            | Keeps the row; sets `active: false` and `deletedAt`                                                                                           |
| `price.created`                            | `prices`              | Fixed prices only                                                                                                                             |
| `price.updated`                            | `prices`              | Fixed prices only                                                                                                                             |
| `price.deleted`                            | `prices`              | Keeps the row; sets `active: false` and `deletedAt`                                                                                           |
| `subscription_schedule.updated`            | Passthrough           | A scheduled renewal change was edited                                                                                                         |
| `subscription_schedule.completed`          | Passthrough           |                                                                                                                                               |
| `subscription_schedule.released`           | Passthrough           | The subscription continues without the schedule                                                                                               |
| `subscription_schedule.canceled`           | Passthrough           |                                                                                                                                               |
| `invoice.upcoming`                         | Passthrough           | A preview of the next renewal. It has no invoice ID                                                                                           |
| `setup_intent.succeeded`                   | Passthrough           | A payment method was saved                                                                                                                    |
| `setup_intent.setup_failed`                | Passthrough           |                                                                                                                                               |
| `payment_method.attached`                  | Passthrough           |                                                                                                                                               |
| `payment_method.detached`                  | Passthrough           |                                                                                                                                               |
| `payment_method.automatically_updated`     | Passthrough           | The card network supplied new card details                                                                                                    |
| `transfer.created`                         | Passthrough           | The component records transfers when it creates them                                                                                          |
| `transfer.reversed`                        | Passthrough           |                                                                                                                                               |

Note: Subscription and invoice events use v1 Billing API event names even when the billing entity is a V2 account referenced via `customer_account`.

#### Expired checkout sessions

Stripe sends `checkout.session.expired` when an open session times out or is
expired through the API or Dashboard. The component sets the stored session's
`status` to `expired` and keeps its user, organization and metadata. This works
for payment and subscription sessions, on the platform or a connected account.
It never creates a payment or subscription, and no `checkoutSession.onCompleted`
trigger or `onCheckoutCompleted` hook runs.

React to it with `onEvent` or a typed event callback, for example to release
reserved stock. Add it to `retryOnHookError` if the callback must succeed:

```ts
stripe.registerRoutes(http, {
  // ...
  events: {
    "checkout.session.expired": async (ctx, event) => {
      const session = event.data.object as Stripe.Checkout.Session;
      await ctx.runMutation(internal.orders.releaseHold, {
        stripeSessionId: session.id,
      });
    },
  },
  retryOnHookError: (event) => event.type === "checkout.session.expired",
});
```

Callbacks receive every verified event, even one that arrives late, so make them
idempotent and read the stored session if its current status matters.

Endpoints created before this event was supported need it added once; see
[Adding new events to an existing endpoint](#adding-new-events-to-an-existing-endpoint).

#### Delayed payment methods

Some payment methods, such as bank debits, settle days after checkout. The session
is `complete` right away, with `paymentStatus: "unpaid"`, so
`checkoutSession.onCompleted` and `onCheckoutCompleted` run **before the money
arrives**. If you accept these methods, check `paymentStatus` there and deliver only
when it is `"paid"` or `"no_payment_required"`. Otherwise deliver from
`events["checkout.session.async_payment_succeeded"]`, and tell the customer about a
failure from `events["checkout.session.async_payment_failed"]`. Neither event runs
the completed trigger again. A session stored before the webhook arrived, or by an
older version, has no `paymentStatus`.

#### Payments in progress

`payment_intent.requires_action` and `payment_intent.processing` store the payment
before its outcome is known, for example during 3D Secure or a bank debit. The row
has `isAwaitingOutcome: true` until the first success, failure or cancellation.
`payment.onCreate` waits for that outcome and still runs once, so an unfinished
payment is never announced as a new one. Always check `status === "succeeded"`
before you treat a payment row as paid.

#### Deleted products and prices

The row stays, because subscriptions, prices and your own data can refer to it. It
becomes `active: false` with a `deletedAt` time, and `product.onUpdate` or
`price.onUpdate` runs. Reads that filter on `active` no longer return it.

#### Payout cancellations

Dedicated payout cancellations use the same signed V1 endpoint, payout record
and connected-account association as other payout events. Generic `onEvent`
and `events["payout.canceled"]` callbacks run after reconciliation. Cancellation
does not invoke the paid/completed convenience hook. Normal verified replay is
deduplicated by the existing event ledger.

When upgrading from 0.11.0 or earlier, add `payout.canceled` to the existing V1
endpoint's selected events. New endpoints created with the corrected package's
defaults include it. Updating the library alone does not edit an existing provider
endpoint or recover already missed events. Consumers must adopt a published
version containing this correction; a merged source fix is not a package release.

## Trigger API

The trigger system follows the BetterAuth pattern: define callbacks at client init time, export the `syncWebhook`/`asyncWebhook` pair via `webhookHandlers()`, and pass their function references to `registerRoutes` via `webhooks`.

### SyncTriggers

Sync triggers run in the same transaction as the component's database write. They must be DB-only and idempotent. Throwing from a sync trigger rolls back the entire transaction (including the component upsert), causing Stripe to retry the webhook.

```typescript
interface SyncTriggers {
  account?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
  subscription?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
    onDelete?: (
      ctx,
      doc,
      oldDoc?: StripeComponentSubscription | null,
    ) => Promise<void>;
  };
  checkoutSession?: {
    onCompleted?: (ctx, doc) => Promise<void>;
  };
  product?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
  price?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
  invoice?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
  payment?: {
    onCreate?: (ctx, doc) => Promise<void>;
  };
  payout?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
  refund?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
  dispute?: {
    onCreate?: (ctx, doc) => Promise<void>;
    onUpdate?: (ctx, newDoc, oldDoc) => Promise<void>;
  };
}
```

`subscription.onDelete` receives the resulting canceled mirror as argument two
and its exact unique pre-upsert document as argument three, in the same
transaction. Confirmed absence is `null`. The third argument is optional to
preserve two-argument consumers and legacy callers; `undefined` does not certify
absence. Duplicate cached identities reject before upsert, and a missing or
ambiguous resulting row also rejects. Callback failures roll back both mirror
and host writes. Metadata can locate host scopes to invalidate; it never proves
original purchase provenance. With no delete callback, mirror-only behavior is
unchanged.

### AsyncHooks

Async hooks run after the component's database write commits, in a separate scheduled action. Use these for external API calls (email, Slack, analytics). Failures do not roll back the component write.

```typescript
interface AsyncHooks {
  onAccountUpdated?: (ctx, account) => Promise<void>;
  onCheckoutCompleted?: (ctx, session) => Promise<void>;
  onSubscriptionUpdated?: (ctx, subscription) => Promise<void>;
  onSubscriptionCanceled?: (ctx, subscription) => Promise<void>;
  onTrialEnding?: (ctx, subscription) => Promise<void>;
  onInvoicePaid?: (ctx, invoice) => Promise<void>;
  onInvoicePaymentFailed?: (ctx, invoice) => Promise<void>;
  onPaymentSucceeded?: (ctx, payment) => Promise<void>;
  onPaymentFailed?: (ctx, payment) => Promise<void>;
  onPayoutCompleted?: (ctx, payout) => Promise<void>;
  onRefundCreated?: (ctx, refund) => Promise<void>;
  onDisputeCreated?: (ctx, dispute) => Promise<void>;
  onDisputeClosed?: (ctx, dispute) => Promise<void>;
}
```

### webhookHandlers()

Returns the `{ syncWebhook, asyncWebhook }` pair that bridges your app callbacks into the webhook processing pipeline. Export them from a Convex module (e.g. `convex/stripe.ts`) so they get function references the webhook handler can call:

```typescript
export const { syncWebhook, asyncWebhook } = stripe.webhookHandlers();
```

Then pass the module to `registerRoutes` as `webhooks: internal.stripe`.

**How `syncWebhook` works.** It is a single internal mutation that routes by a `dispatcher` discriminator to perform the component table upsert **and** your configured sync trigger inside one transaction. It reads the existing doc (to decide `onCreate` vs `onUpdate` and supply `oldDoc`), runs the upsert, re-reads the doc, and invokes your trigger. If the trigger throws, the whole mutation — including the component write — rolls back, the webhook handler marks the ledger row `failed`, and returns 500 so Stripe retries. On retry, failed ledger rows are reset and the event is reprocessed.

**How `asyncWebhook` works.** It is a single internal action that routes by a `hook` discriminator. After the `syncWebhook` transaction commits and the ledger marks the event `processed`, the webhook handler schedules `asyncWebhook` via `ctx.scheduler` with the committed doc. Hook failures never roll back the component write.

Exactly one hook (at most) is scheduled per event:

| Stripe event                                      | Scheduled hook              |
| ------------------------------------------------- | --------------------------- |
| `v2.core.account*` (all account lifecycle events) | `afterAccountUpdated`       |
| `checkout.session.completed`                      | `afterCheckoutCompleted`    |
| `customer.subscription.created` / `.updated`      | `afterSubscriptionUpdated`  |
| `customer.subscription.deleted`                   | `afterSubscriptionCanceled` |
| `customer.subscription.trial_will_end`            | `afterTrialEnding`          |
| `invoice.paid`                                    | `afterInvoicePaid`          |
| `invoice.payment_failed`                          | `afterInvoicePaymentFailed` |
| `payment_intent.succeeded`                        | `afterPaymentSucceeded`     |
| `payment_intent.payment_failed`                   | `afterPaymentFailed`        |
| `payout.paid`                                     | `afterPayoutCompleted`      |
| `refund.created`                                  | `afterRefundCreated`        |
| `charge.dispute.created`                          | `afterDisputeCreated`       |
| `charge.dispute.closed`                           | `afterDisputeClosed`        |

All other mirrored events (e.g. `checkout.session.expired`, `payment_intent.canceled`, `customer.subscription.paused`, `invoice.voided`, `refund.updated`) update the component tables but schedule no hook. Passthrough events do neither. Use `events[type]` for both.

> **Note:** async hooks should be idempotent. Duplicate delivery is possible in rare ledger-failure cases (e.g. the event is processed and the hook scheduled, but the ledger update fails and Stripe redelivers).

The raw callbacks you pass to `triggers` and `hooks` on the `BetterStripe` constructor are the source of truth for app behavior. The exported `syncWebhook`/`asyncWebhook` pair is the bridge that makes them callable from the Convex runtime — events whose triggers you did not configure simply run the upsert (no sync trigger) and schedule no hook.

### Dunning & smart retries

Failed recurring payments are recovered by **Stripe Smart Retries**, not by any retry loop in this library. The component never re-attempts a charge itself — it tracks the delinquency and fires hooks so your app can notify the customer. Retry _timing and count_ are owned entirely by Stripe.

**Required Dashboard settings** (Stripe controls the schedule; enable these once):

- **Subscriptions:** Dashboard → **Billing → Revenue recovery → Retries** — turn on **Smart Retries** (Stripe's recommended, ML-timed schedule). Also set what happens when retries are exhausted (leave `past_due`, mark `unpaid`, or cancel).
- **One-time invoices:** Dashboard → **Settings → Billing → Invoices** — configure retry behavior for invoices not tied to a subscription.
- Ensure the `invoice.payment_failed` and `customer.subscription.updated` events are delivered to your webhook endpoint.

**What the component surfaces:**

- The subscription row tracks Stripe's delinquency states — `past_due` (first failed charge) and `unpaid` (retries exhausted) — arriving via `customer.subscription.updated`, which fires **`onSubscriptionUpdated`**.
- Each `invoice.payment_failed` fires **`onInvoicePaymentFailed`** with the committed invoice. Under Smart Retries the invoice carries `nextPaymentAttempt` (ISO time of Stripe's next retry) and `attemptCount`, so a dunning email can tell the buyer exactly when Stripe will try again. Both clear once the invoice is paid or retries stop.

`onInvoicePaymentFailed` is the **invoice-level** (subscription-cycle) failure — distinct from `onPaymentFailed`, which fires on a one-time **PaymentIntent** failure (`payment_intent.payment_failed`) and receives a payment, not an invoice.

> **Limitation:** `nextPaymentAttempt` is captured from the `invoice.payment_failed` payload, which is correct for Smart Retries. If you instead use a **custom retry _automation_**, Stripe sets `next_payment_attempt` on `invoice.updated` (not `invoice.payment_failed`); the component does not currently process `invoice.updated`, so the retry timestamp may lag until the next handled invoice event.
