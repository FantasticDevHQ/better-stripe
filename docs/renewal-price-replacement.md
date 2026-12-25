# Change a subscription price at renewal

A customer pays for a month, then wants another product's price from the next
month. This guide moves one subscription to that price when the paid period ends:
the current price stays in place until then, nothing is prorated, and your app
shows only what Stripe has confirmed.

It works in **Stripe test mode only**. Live keys are refused before any request.
[Recovery after a restart is not available yet](#after-a-restart).

You need a Convex app with the component installed, `STRIPE_SECRET_KEY` set to a
test key, authenticated users (`ctx.auth`), and a server-side record of who owns
which subscription.

## How it works

| Step              | Call                                                                    | Stripe requests                      |
| ----------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| 1. Read the terms | `readRenewalPriceReplacementContext`                                    | Reads only                           |
| 2. Record consent | Your own mutation                                                       | None                                 |
| 3. Attach         | `prepareRenewalAttachmentOperation`, then `attachRenewalSchedule`       | Reads, then at most one write        |
| 4. Configure      | `prepareRenewalConfigurationOperation`, then `configureRenewalSchedule` | Reads, then at most one write        |
| 5. Observe        | `observeRenewalPriceReplacement`                                        | Reads only, repeat whenever you like |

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
  positive integer revision. Do not use a plain UUID as the ID: about 1 in 50 has 13
  digits in a row, ignoring hyphens, and the SDK refuses those as possible card
  numbers before it writes anything.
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
| `unknown`, `timeout`          | Possibly                      | Observe. Never send it again and never create a second operation.                 |
| `conflict`                    | Possibly, by another attempt  | Keep the evidence and find the other attempt or writer.                           |

The SDK sends each write at most once. It does not retry, change keys, or cancel or
release a schedule to undo a step.

**A lost attachment response** stays `unknown` with reason
`unacknowledged_schedule`. Stripe may have created a schedule, but no receipt proves
that this operation created it, so the SDK never adopts it. Look at the subscription
in the Stripe Dashboard and decide there.

**A lost configuration response** also reads as `unknown` while the change is
pending, even if Stripe accepted it. After the renewal, observation can still prove
`effective`.

**An attached schedule without a new price** cannot be configured later: the window
and the live attachment are gone. The current price keeps renewing. Release the
schedule in Stripe before you try again with a new approval.

### After a restart

Restart recovery is not available yet. If the process stops while an operation is
running, its result is reported as `unknown`, and the SDK does not resume or replay
it. Your app must resolve it with a fresh observation, and by looking in Stripe when
that observation is also `unknown`.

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
  store them. This applies to your own IDs and idempotency keys too.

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
