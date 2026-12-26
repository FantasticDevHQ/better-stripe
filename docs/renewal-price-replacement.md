# Change a subscription price at renewal

A customer pays for a month, then wants another product's price from the next
month. This guide moves one subscription to that price when the paid period ends:
the current price stays in place until then, nothing is prorated, and your app
shows only what Stripe has confirmed.

It works in **Stripe test mode only**. Live keys are refused before any request.
If your process stops halfway, you can [read what was retained and replay a lost
request once](#after-a-restart).

You need a Convex app with the component installed, `STRIPE_SECRET_KEY` set to a
test key, authenticated users (`ctx.auth`), and a server-side record of who owns
which subscription.

## How it works

| Step                | Call                                                                    | Stripe requests                      |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| 1. Read the terms   | `readRenewalPriceReplacementContext`                                    | Reads only                           |
| 2. Record consent   | Your own mutation                                                       | None                                 |
| 3. Attach           | `prepareRenewalAttachmentOperation`, then `attachRenewalSchedule`       | Reads, then at most one write        |
| 4. Configure        | `prepareRenewalConfigurationOperation`, then `configureRenewalSchedule` | Reads, then at most one write        |
| 5. Observe          | `observeRenewalPriceReplacement`                                        | Reads only, repeat whenever you like |
| If a result is lost | `replayRenewalOperation`                                                | Reads, then at most one replay       |

Attaching creates a Stripe subscription schedule from the subscription as it is.
Configuring adds the new price to that schedule, starting when the paid period
ends. Neither step reports a scheduled or effective change; only observation does.

Import everything from `@fantastic.dev/better-stripe/node`, in an action file that
starts with `"use node"`. The default entry point does not load the renewal engines,
and the methods refuse there.

## What your app is responsible for

The SDK sends the requests and proves the result. Your app decides whether a
change may happen:

- **Identity.** Resolve the customer from `ctx.auth`. Never accept a user,
  subscription or price ID from the browser as proof of ownership.
- **Policy and consent.** Decide which price is allowed, show both prices and the
  date, and store what the customer approved. Give each approval its own ID and a
  positive integer revision. A plain UUID works.
- **Durable identity.** Save the prepared operation and your reference to it in one
  mutation, before calling the SDK. Keep the operation IDs and Stripe idempotency
  keys. Never generate new ones to get past an unknown result.
- **One writer.** The SDK checks the subscription immediately before each write, but
  Stripe offers no lock. Stop your other code, and people using the Dashboard, from
  changing the same subscription meanwhile.
- **Access.** The SDK never changes membership or entitlements. Apply yours when an
  observation returns `effective`.
- **When to observe.** Nothing observes by itself. Check after scheduling, and again
  after the renewal date, for example when the customer opens the page. Each read
  needs a signed-in user (`ctx.auth`), so a cron job or webhook handler cannot
  observe on its own.

## Schedule the change

Run steps 3 and 4 in **one action with one `BetterStripe` instance**. Configuration
uses the live attachment, which exists only there, and both share one 30-second
window that starts at the attachment's `firstDispatchedAt`. The window is never
extended, so ask for consent before this action, not inside it.

`expected` below names the exact subscription, item, prices, products and period the
customer approved. Your own mutations, shown as `internal.changes`, authenticate the
customer and check the approval.

```ts
"use node";

import {
  BetterStripe,
  prepareRenewalAttachmentOperation,
  prepareRenewalConfigurationOperation,
} from "@fantastic.dev/better-stripe/node";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { action, env } from "./_generated/server";

const journal = components.betterStripe.renewalOperations.queries;
const seconds = () => Math.floor(Date.now() / 1000);

export const schedule = action({
  args: { changeId: v.id("changes") },
  handler: async (ctx, { changeId }) => {
    const stripe = new BetterStripe(components.betterStripe, {
      STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
    });
    // Checks the customer and the approval, and lets each approval start once.
    const { expected, authorization } = await ctx.runMutation(
      internal.changes.begin,
      { changeId },
    );

    // Attach. This read refuses terms that changed since the approval.
    const context = await stripe.readRenewalPriceReplacementContext(ctx, {
      expected,
    });
    const attachment = await prepareRenewalAttachmentOperation({
      preparation: {
        subscription: context.subscription,
        targetPrice: context.targetPrice,
        billingCustomer: context.billingCustomer,
        expected,
        key: authorization.id,
      },
      authorization, // { scope, id, revision } from your consent record.
      logicalOperationId: `${authorization.id}:attach`,
      attachKey: `renewal:${authorization.id}:attach`,
      firstDispatchedAt: seconds(),
    });
    // Calls createAuthorizedOperation and saves the ID in the same transaction.
    const attachmentId = await ctx.runMutation(internal.changes.store, {
      changeId,
      stage: "attachment",
      ...attachment,
    });
    const attached = await stripe.attachRenewalSchedule(ctx, {
      operationId: attachmentId,
      requestBinding: attachment.requestBinding,
      authorizationQuery: internal.changes.authorizeAttachment,
    });
    if (attached.status !== "attached_incomplete") return attached.status;

    // Configure, from the receipt the attachment just stored.
    const parent = await ctx.runQuery(journal.loadAuthorizedOperation, {
      operationId: attachmentId,
    });
    const receipt = await ctx.runQuery(journal.readProviderAcknowledgement, {
      operationId: attachmentId,
    });
    if (!parent?.activeAttempt || !receipt) return "unknown";
    const configuration = await prepareRenewalConfigurationOperation({
      attachment: {
        operationId: attachmentId,
        recordJSON: parent.recordJSON,
        attemptId: parent.activeAttempt.attemptId,
        sourcePayloadId: parent.activeAttempt.payloadId,
        receiptJSON: receipt.receiptJSON,
      },
      authorization,
      logicalOperationId: `${authorization.id}:configure`,
      configureKey: `renewal:${authorization.id}:configure`,
      firstDispatchedAt: seconds(),
    });
    const configurationId = await ctx.runMutation(internal.changes.store, {
      changeId,
      stage: "configuration",
      ...configuration,
    });
    const configured = await stripe.configureRenewalSchedule(ctx, {
      operationId: configurationId,
      requestBinding: configuration.requestBinding,
      authorizationQuery: internal.changes.authorizeConfiguration,
    });
    return configured.status;
  },
});
```

The `store` mutation passes `createArgs` to
`components.betterStripe.renewalOperations.mutations.createAuthorizedOperation` and
saves the returned `operationId`. Treat a `conflict` as an error, never as a reason to
choose new keys. The two authorization queries must return exactly `true`, and only
while the approval still stands for the exact `expected` selectors they receive. If
the customer withdraws after the attachment, configuration is refused and the
subscription keeps its current price with an incomplete schedule.

The example app has complete versions of these functions in
[`example/convex/renewalChange`](https://github.com/FantasticDevHQ/better-stripe/tree/main/example/convex/renewalChange).

## Show what Stripe confirms

```ts
const observed = await stripe.observeRenewalPriceReplacement(ctx, {
  attachmentOperationId,
  configurationOperationId, // As soon as that operation exists.
  componentScope: "primary",
  observationQuery: internal.renewalAuthorization.observe,
  invoiceQuery: internal.renewalAuthorization.invoices,
});
```

| `status`              | What to tell the customer                                                         |
| --------------------- | --------------------------------------------------------------------------------- |
| `none`                | The current price continues. Nothing is scheduled.                                |
| `attached_incomplete` | The current price continues. A schedule exists, but no new price is set.          |
| `pending`             | The new price starts on `effectivePeriodBoundary`. The current one applies today. |
| `effective`           | The new price is active. This does not mean the renewal invoice is paid.          |
| `unknown`             | We cannot confirm the change. Do not show it as scheduled or as failed.           |
| `conflict`            | Stripe no longer matches this change. Someone must look at it.                    |
| `refused`             | Your permission query, or the supported profile, did not allow the read.          |

The date never decides the state: a change stays `pending` until Stripe reports the
new price. [Observe a renewal price replacement](./client-api.md#observe-a-renewal-price-replacement)
lists every reason, the two permission queries and how to keep the evidence.

## When a step does not succeed

| Result of attach or configure | Did Stripe receive the write? | What to do                                                                        |
| ----------------------------- | ----------------------------- | --------------------------------------------------------------------------------- |
| `not_dispatched`              | No, not this write            | Before attachment, fix the cause and ask for a new approval. After it, see below. |
| `attached_incomplete`         | Yes, the attachment           | Continue with configure in the same action.                                       |
| `configure_acknowledged`      | Yes, both                     | Observe. The change is not confirmed as scheduled until then.                     |
| `unknown`, `timeout`          | Possibly                      | Observe, or [replay it once](#after-a-restart). Never create a second operation.  |
| `conflict`                    | Possibly, by another attempt  | Keep the evidence and find the other attempt or writer.                           |

The SDK sends each write once, and a second time only if you ask for its single
replay. It never retries by itself, changes keys, or cancels or releases a schedule
to undo a step.

An `unknown` result with reason `provider_refused` is the exception to "possibly":
Stripe rejected the request, so nothing was written. The journal keeps that refusal.

**A lost attachment response** stays `unknown` with reason
`unacknowledged_schedule`. Stripe may have created a schedule, but no receipt proves
that this operation created it, so the SDK never adopts it. A [replay](#after-a-restart)
within a day can still recover the receipt. After that, look at the subscription in
the Stripe Dashboard and decide there.

**A lost configuration response** also reads as `unknown` while the change is
pending, even if Stripe accepted it. A replay can recover its receipt too, and then
observation reports `pending`. After the renewal, observation can prove `effective`
without it.

**An attached schedule without a new price** cannot be configured later: the window
and the live attachment are gone. The current price keeps renewing. Release the
schedule in Stripe before you try again with a new approval.

### After a restart

Nothing resumes by itself. The journal keeps what is known about each operation, and
your app decides what happens next.

**Read the retained status.** It needs only the operation ID you saved, and sends
nothing to Stripe. Authenticate the customer first, as for every journal read:

```ts
const retained = await ctx.runQuery(journal.readOperationStatus, {
  operationId,
});
```

| `status`            | What the journal proves                                          | What to do                                        |
| ------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| `prepared`          | The operation was stored. No attempt started.                    | Nothing was sent. Ask for a new approval.         |
| `reserved`          | An attempt started, but no request was recorded as sent.         | Nothing was sent. Ask for a new approval.         |
| `unknown`           | The request may have reached Stripe. No answer was kept.         | Observe, or replay it once.                       |
| `response_retained` | Stripe answered, but the process stopped before the receipt.     | Call the replay method. It sends no second write. |
| `acknowledged`      | Stripe accepted the request and the receipt is kept.             | Observe.                                          |
| `refused`           | Stripe rejected the request. Nothing was written. See `refusal`. | Fix the cause and ask for a new approval.         |

If a replay of `response_retained` returns `unknown`, the kept answer does not match
the request. Look in the Stripe Dashboard to resolve it.

Wait until the original action has certainly ended before you act on `prepared` or
`reserved`. `retained.replay` holds `used`, `opensAtMs` and `closesAtMs`.

**Replay an unknown request once.** `replayRenewalOperation` works for both stages,
from any Node action and any SDK instance:

```ts
const result = await stripe.replayRenewalOperation(ctx, {
  operationId,
  requestBinding, // The one you saved with the operation.
  authorizationQuery: internal.changes.authorizeReplay,
});
```

It sends the retained request again with its original path, body, API version and
idempotency key. If Stripe already handled that key, it returns the first answer
instead of writing twice. If the first request never arrived, this one is the write.

- **You authorize it.** The query must return exactly `true`. It receives
  `capability: "renewal_replay_v1"`, the `stage` and the same approval, binding and
  `expected` fields as the original step. Do not reuse a query that ignores
  `capability`.
- **Only once, for good.** The journal records the replay just before it is sent.
  That record is never cleared, also when the second answer is lost too, and two
  simultaneous calls cannot both send.
- **Within a fixed window.** It opens two minutes after the original
  `firstDispatchedAt`, when that request can no longer be running. It closes one
  minute before the key is 24 hours old or the paid period ends, whichever is first.
- **Only for unchanged terms.** The SDK rereads the subscription, prices and customer
  first. Changed terms or a failed read stop the call without using the replay. New invoices
  for other purchases do not count as a change.

| Result of the replay                            | Meaning                                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `attached_incomplete`, `configure_acknowledged` | The receipt is now retained. `replayed` is `false` if the journal already had the answer.    |
| `refused`                                       | Stripe rejected the request. Nothing was written.                                            |
| `not_replayed`                                  | This call sent no write. It says **nothing** about the original request. See `reason`.       |
| `conflict`                                      | The binding is not the stored one, or Stripe reported a conflict for the key.                |
| `unknown`, `timeout`                            | Still unknown. If the replay was used, observe, and look in the Stripe Dashboard to resolve. |

A replayed attachment recovers its receipt, not the live attachment that
configuration needs. The current price keeps renewing on that schedule, as described
above. If the approval is no longer wanted, do not replay an attachment: when the
first request never arrived, the replay creates the schedule.

## Supported subscriptions

Everything here must be true. Anything else is refused before a write, and no
setting is dropped silently.

- Platform-owned, in test mode, on Stripe API version `2026-09-30.endive`, with an
  Accounts v2 customer account. Requests on behalf of a connected account
  (`Stripe-Account`) are not supported.
- Status `active`, without a schedule, trial, pause, planned cancellation, pending
  update or pending invoice item.
- Classic billing mode, with a monthly or yearly anchor on day 1 to 28.
- Exactly one licensed item with a positive whole quantity. Metered prices and
  several items are not supported. The quantity stays the same.
- A new price with the same currency, interval and interval count. It may belong to
  another product.
- No discounts on the subscription, its item or the customer.
- No billing thresholds, no enabled managed payments, and no
  `application_fee_percent`, not even zero.
- No identifiers or text that look like a secret or a payment card number, such as
  13 digits in a row, even with hyphens or spaces between them. The SDK refuses to
  store them. This applies to your own IDs and idempotency keys too, except that
  digits inside a standard hyphenated UUID do not count as a card number.

Also not supported: changing the price immediately, changing quantity or cadence,
changing or cancelling a scheduled change, and releasing a schedule.

The detailed profiles are in [attachment](./renewal-attachment.md),
[configuration](./renewal-configuration.md) and
[observation](./client-api.md#supported-profile).

## Try it in the example app

The example's **Plan change at renewal** page shows the current terms, an incomplete
attachment, the scheduled change and the effective change, using only the public
methods above. It needs a real signed-in identity; the
[example README](https://github.com/FantasticDevHQ/better-stripe/blob/main/example/README.md#change-a-price-at-renewal)
explains how to open it.

The automated tests run the real app, component and SDK against a **simulated**
Stripe. They cover a complete renewal to another product, a refusal and an unknown
result. They do not prove how Stripe itself behaves; run the change in your own
sandbox, with a test clock, before you rely on it.

Reading the retained status and replaying are tested in the SDK instead, against
answers recorded from a Stripe sandbox: acknowledged, refused, applied but lost, and
never received, for both stages.
