# Server API

## Client API reference

The pure `prepareRenewalPriceReplacement` export qualifies trusted provider-read
snapshots for an exact cross-product renewal request. It performs no provider I/O
and supplies no schedule writer. See the [renewal replacement contract](./renewal-price-replacements.md)
for its selectors, private binding, required staged protocol and preservation gate.

For the complete workflow, from consent to an effective price, see
[Change a subscription price at renewal](./renewal-price-replacement.md).

### Public renewal attachment

`prepareRenewalAttachmentOperation(options)` is a pure helper that constructs
the immutable component journal creation arguments and request binding.
`BetterStripe.attachRenewalSchedule(ctx, options)` is available through
`@fantastic.dev/better-stripe/node` in a Convex Node action. It accepts the stored
`operationId`, exact `requestBinding` and a host `authorizationQuery`.

The initial profile is test-mode platform subscriptions using API version
`2026-09-30.endive`, classic billing, an ordinary anchor, unchanged cadence and
no subscription, item or inherited customer discounts. It makes at most one
creation POST per original operation. Outcomes are `attached_incomplete`,
`not_dispatched`, `conflict`, `timeout` or `unknown`. A timeout retains an
explicitly unknown outcome. Attachment does not configure a future
price. There are no automatic retries. A lost result can be
[replayed once](#replay-a-retained-renewal-operation). See the
[attachment guide](renewal-attachment.md) for preparation, authorization,
readback, fixed deadlines and concurrent-writer limits.

### Pure renewal material observation

```ts
inspectRenewalScheduleMaterialV2(
  options: InspectRenewalScheduleMaterialV2Options,
): Promise<RenewalScheduleMaterialObservationV2>
```

This standalone package export accepts complete raw `configuration`, five current
`reads` categories and optional raw `configureReceipt`. It rebuilds V2 bindings
and compares full material without provider I/O or trusted-store verification.
Its relations are `attached_unconfigured_match`, `pending_material_match`,
`current_target_material_match`, `terminal_facts_only`, `unknown` and `conflict`.
Acknowledgement and authentication remain unestablished. It is not a method on
`BetterStripe` or a schedule writer.

Both original and current `latest_invoice` fields are required. An `I0` to `I1`
change remains `conflict` with `effective_full_material_drift`; the five-read API
has no owned invoice-history proof. Pending without a raw configure response is
limited to the classic, changed-cadence, explicit-phase-start, one-week consistency
rule. Other unproved future durations remain unknown. See the
[material observation guide](renewal-material-observation.md) for complete input
fields, result limits, capture errors and the 500000-byte/10000-node/depth-40 bounds.

### Component-backed methods

All methods are available on the `BetterStripe` class instance. Methods that call the Stripe API are actions; methods that only read Convex data are queries.

Methods named `get<Entity>` take the component document ID (exception: `getInvoice`, which takes the Stripe invoice ID); methods named `get<Entity>ByStripeId` take the Stripe ID (`acct_...`, `prod_...`, `price_...`, `cs_...`, `sub_...`).

### Account

`closeAccount` and its `restartAccountOnboarding` alias retain a durable closure
record before contacting Stripe. Successful closure removes the active account
mapping but preserves the original user/organization ownership, close timestamp
and financial rows. A pending attempt pins its owner through retry; delayed
account upserts cannot revive a closed recipient. Retrying after provider success
and local persistence failure retrieves provider state and completes locally
without closing an already closed account again. A required provider lookup that
fails now stops closure rather than submitting an empty configuration guess.

`getClosedAccountByStripeId(ctx, { stripeAccountId })` retrieves closed provenance;
`listClosedAccountsByUserId(ctx, { userId, paginationOpts })` discovers personal
closed accounts using indexed pages of 1–100 records. Organization accounts are
excluded from personal discovery. These are trusted host APIs: authenticate the
actor and check both original user and organization scope before passing the
historical Stripe account ID to existing payout, transfer or commission readers.
A supplied userId or a replacement account never proves historical ownership.
An untracked legacy closure has no invented owner and is not discoverable as a
personal account. Records deleted before this contract cannot be reconstructed.

Closure provenance does not evaluate outstanding funds, reservations, recovery
liabilities or permission to create a replacement. Applications must enforce
those policies before exposing `AccountCloseCard`; its render props provide
presentation and confirmation, not financial authorization. Do not use closure
as an automatic delete-and-recreate onboarding reset. Existing active-account
getters keep their signatures and exclude completed closures; historical readers
retain original financial references. The Vite reference's
[closed-account authorization example](https://github.com/FantasticDevHQ/better-stripe/blob/main/example/README.md#closed-account-history)
shows where the host's authenticated-actor check belongs.

#### Closure observations and confirmed scope

`previewAccountClosure(ctx, { stripeAccountId, sessionLimit? })` is a bounded,
read-only action for an exact host-authorized account. It freshly reads provider
account configurations and closed state, the existing account balance reader,
one `status: "open"` Checkout page (default 25, maximum 100), and the indexed
component usage blockers shared with closure. It creates no closure intent and
makes no provider write. Do not pass an arbitrary browser account ID as authority.

Each observation is `{ status: "observed", value }` or `{ status: "unknown" }`.
Balances retain every returned currency's separate available and pending amounts.
Any nonzero amount, including negative amounts, produces `nonzero_balance`;
currencies and available/pending amounts are not netted. Open sessions produce
`open_checkout_sessions`. Usage corrections, open prepaid credits and managed
usage enrollment retain their component blocker names. A truncated session page
adds `open_sessions_truncated`; unavailable or malformed sources remain unknown.
The result always has `financialCoverage: "unknown"` and
`financial_coverage_unknown`. Zero balances and an empty complete page establish
only those observations, never settlement of all liabilities. There is no
`eligible` flag or host-provided completeness override.

After independent host authorization, financial clearance and explicit whole-account
confirmation, pass `expectedAppliedConfigurations` to `closeAccount` (or its alias).
The guarded path requires exact original stored scope/ownership and a fresh exact-ID
provider observation before an active-account close POST. Changed, missing,
duplicate or unsupported scope fails without a POST. It never rewrites the saved
original role set on retry. A legacy original with unknown scope stays held.
An observed same-account terminal `closed: true` can reconcile retained original
ownership/history without another POST, including after a lost response or a
pre-dispatch crash. This proves observed account state, not that our request caused
closure. A close acknowledgement must match the original ID and closed state.

This is a point-in-time scope guard. Provider changes between read and close are
not atomically fenced; financial writers and outstanding obligations require
separate host/component contracts. Omitting the option preserves the existing
unguarded behavior, including first-call cached configurations. Integrations
adopting this guard must pass it explicitly. The public
`closeAccountOptionsSchema` and `accountClosurePreviewOptionsSchema` validate
these SDK inputs; `CloseAccountOptions` and `AccountClosurePreview` expose the
matching types. Restarting onboarding remains closure, never reopening an account.

| Method                                                                            | Description                                                                  |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `createAccount(ctx, { userId, email?, name?, country?, orgId?, metadata? })`      | Create a V2 account in Stripe and the component database                     |
| `getAccount(ctx, { accountId })`                                                  | Get account by component document ID                                         |
| `getAccountByStripeId(ctx, { stripeAccountId })`                                  | Get account by Stripe account ID                                             |
| `getOrCreateAccount(ctx, { userId, email?, name?, country?, orgId?, metadata? })` | Get existing or create new account                                           |
| `getAccountByUserId(ctx, { userId })`                                             | Get account by app-layer user ID                                             |
| `getAccountByOrgId(ctx, { orgId })`                                               | Get account by organization/team ID                                          |
| `getAccountOnboardingStatus(ctx, { accountId })`                                  | Get Connect onboarding status (by component document ID)                     |
| `updateAccount(ctx, { stripeAccountId, email?, name?, metadata? })`               | Update account fields                                                        |
| `createAccountLink(ctx, { stripeAccountId, refreshUrl, returnUrl, type })`        | Create Connect onboarding or update link                                     |
| `createAccountSession(ctx, { stripeAccountId, components })`                      | Create embedded account management session                                   |
| `createLoginLink(ctx, { stripeAccountId })`                                       | Create Express dashboard login link                                          |
| `addRecipientConfiguration(ctx, { stripeAccountId })`                             | Add recipient configuration to an existing account                           |
| `getV2Account(ctx, { stripeAccountId, include? })`                                | Retrieve a V2 account directly from Stripe                                   |
| `updateV2Account(ctx, { stripeAccountId, updateParams })`                         | Update a V2 account in Stripe                                                |
| `listStripeAccounts(ctx, { limit? })`                                             | List V2 accounts directly from Stripe                                        |
| `closeAccount(ctx, { stripeAccountId })`                                          | Close a V2 account; returns `{ closed: boolean }`                            |
| `restartAccountOnboarding(ctx, { stripeAccountId })`                              | Close the account so onboarding can restart fresh                            |
| `setAccountStatementDescriptor(ctx, { stripeAccountId, statementDescriptor })`    | Set (or `null` to clear) the account's per-store statement-descriptor suffix |
| `createDisputeSession(ctx, { stripeAccountId })`                                  | Create an embedded Account Session scoped to the seller's disputes           |

### Product and Price

`ensurePrice(ctx, { stripeProductId, lookupKey, unitAmount, type, idempotencyKey, currency?, interval?, intervalCount? })` finds a price by its provider lookup key, verifies its immutable terms, and adopts the price and product into the component mirrors. If absent, it creates the price with the supplied idempotency key. A matching provider result repairs a failed mirror write on retry. Inactive prices, different products or pricing terms, and metered or transformed pricing are rejected. Choose a new versioned lookup key when changing price terms; existing subscriptions retain their current price.

Scope the idempotency key to one catalog operation and reuse it only with identical creation parameters. Authorize product access in your host action. `getStripePriceByLookupKey(ctx, { lookupKey })` reads Stripe without changing mirrors. `adoptProduct(ctx, { stripeProductId, accountId? })` imports an existing provider product, preserving existing ownership and rejecting reassignment. Adoption does not update provider metadata or statement descriptors. `createPrice` also accepts `lookupKey` for callers handling adoption themselves. Tier names, lookup-key version policy, and entitlement mapping remain in the host app.

| Method                                                                                                                | Description                                 |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `createProduct(ctx, { name, description?, active?, accountId?, metadata?, statementDescriptor?, idempotencyKey? })`   | Create product in Stripe and component DB   |
| `getProduct(ctx, { productId })`                                                                                      | Get product by component document ID        |
| `getProductByStripeId(ctx, { stripeProductId })`                                                                      | Get product by Stripe product ID            |
| `listProducts(ctx, { accountId?, active?, limit? })`                                                                  | List products with optional filters         |
| `updateProduct(ctx, { stripeProductId, idempotencyKey?, ...updates })`                                                | Update product fields                       |
| `deactivateProduct(ctx, { stripeProductId, idempotencyKey? })`                                                        | Deactivate product at Stripe                |
| `createPrice(ctx, { stripeProductId, unitAmount, type, currency?, interval?, intervalCount?, nickname?, metadata? })` | Create price in Stripe and component DB     |
| `getPrice(ctx, { priceId })`                                                                                          | Get price by component document ID          |
| `getPriceByStripeId(ctx, { stripePriceId })`                                                                          | Get price by Stripe price ID                |
| `listPrices(ctx, { productId?, active?, limit? })`                                                                    | List prices with optional filters           |
| `updatePrice(ctx, { stripePriceId, ...updates })`                                                                     | Update price fields                         |
| `deactivatePrice(ctx, { stripePriceId })`                                                                             | Deactivate price in Stripe and component DB |

### Product statement descriptors

`createProduct` and `updateProduct` accept `statementDescriptor?: string | null`,
including for platform-owned products without an `accountId`.

| Input                  | Create                                                                           | Update                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Explicit string        | Trim, validate and send `statement_descriptor`                                   | Trim, validate and send `statement_descriptor`                                          |
| Omitted or `undefined` | Keep legacy store/default resolution; a storeless product receives no descriptor | Keep legacy store/default refresh behavior                                              |
| `null`                 | Suppress inheritance and omit the provider field                                 | Send an empty provider field to clear it, without account/default fallback in this call |

Invalid explicit values reject before provider HTTP. An invalid inherited
store/default value retains the legacy logged-skip behavior. Null is an input
for this operation, not a persisted override: a later omitted-option update of
an account-associated product can restore its legacy account/default descriptor.
Use the same explicit input and stable `idempotencyKey` for an identical retry.
The SDK forwards provider errors and does not invent a new key or retry command.

```ts
await stripe.createProduct(ctx, {
  name: "Community membership",
  statementDescriptor: "COMMUNITY ONE",
  idempotencyKey: "catalog:create:original",
});
await stripe.updateProduct(ctx, {
  stripeProductId: originalProductId,
  statementDescriptor: null,
  idempotencyKey: "catalog:descriptor-clear:original",
});
```

#### Omit inherited update descriptors

This additive option is not part of published 0.73.0. The update-only
`inheritStatementDescriptor?: boolean` defaults to the existing behavior.
With `false` and no explicit descriptor, the update omits
`statement_descriptor` without reading mutable Product or account defaults.
An explicit string still overrides with its validated value; explicit `null`
still clears the provider field. Null is not an omission workaround.

| Inheritance option | Explicit descriptor | Update behavior                                     |
| ------------------ | ------------------- | --------------------------------------------------- |
| Omitted or `true`  | Omitted             | Existing store/platform fallback                    |
| `false`            | Omitted             | No descriptor field or ambient Product/account read |
| `false`            | Valid string        | Existing validated explicit value                   |
| `false`            | `null`              | Intentional empty-field clear                       |

```ts
await stripe.updateProduct(ctx, {
  stripeProductId: originalProductId,
  name: originalNormalizedName,
  inheritStatementDescriptor: false,
  idempotencyKey: originalOperationKey,
});
```

The matching Vite update action validates and forwards the optional boolean;
create/deactivate operations and UI flows are unchanged. The host must retain
its authorized immutable command and stable key for an identical retry. This
option suppresses ambient inheritance; it adds no authorization, command
ledger, automatic retry, provider-cache or unknown-ACK guarantee. Tests use
controlled HTTP, not live provider verification. Public release, exact artifact
verification and accepted consumer adoption precede application consumption.

The matching Vite `example/convex/products/actions.ts` forwards the same optional
inputs. Its demo actions do not supply host authorization. A host must authorize
the operator, bind its community to the exact original product and reject shared
products that would need different descriptors. This API does not change payout
accounts, merchant routing or the host's saved community policy. Product updates
do not synchronously refresh the component mirror; retain the existing signed
mirror/read reconciliation contract.

[Stripe's subscription precedence](https://docs.stripe.com/connect/statement-descriptors#subscriptions-and-invoices)
is invoice, product, then the charge-type default. Product configuration can
cover the first automatic subscription invoice before an invoice webhook runs.
It does not configure a one-time card PaymentIntent suffix. The existing invoice
processor's timing and logged-failure limits remain unchanged. Respect the
[descriptor format and combined-length rules](https://docs.stripe.com/get-started/account/statement-descriptors)
and actual platform prefix. Issuers can render descriptors differently; synthetic
transport tests are not live first-invoice, renewal or bank-statement evidence.
Public release, artifact verification and accepted host adoption precede use of
this new option by a downstream app.

### Checkout and Subscription

| Method                                                                                                                                                                                                                                               | Description                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createCheckoutSession(ctx, { userId, stripePriceId, mode, returnUrl, uiMode?, quantity?, trialDays?, accountId?, orgId?, customerEmail?, destinationAccountId?, split?, fee?, amount?, statementDescriptorSuffix?, metadata?, sessionOverrides? })` | Create checkout session (embedded or redirect); payment mode accepts [`lineItems`](#several-line-items-in-one-payment) instead of `stripePriceId`/`quantity`; `destinationAccountId`/`split` route funds, `fee` overrides the platform's configured default |
| `getCheckoutSession(ctx, { sessionId })`                                                                                                                                                                                                             | Get checkout session by component document ID                                                                                                                                                                                                               |
| `getCheckoutSessionByStripeId(ctx, { stripeSessionId })`                                                                                                                                                                                             | Get checkout session by Stripe session ID                                                                                                                                                                                                                   |
| `createSubscription(ctx, { userId, orgId?, customerAccount, stripePriceId, destinationAccountId?, split?, fee?, trialDays?, metadata? })`                                                                                                            | Create a subscription directly for a V2 buyer (off the checkout flow), with the same routing/fee options as checkout                                                                                                                                        |
| `getSubscription(ctx, { subscriptionId })`                                                                                                                                                                                                           | Get subscription by component document ID                                                                                                                                                                                                                   |
| `getSubscriptionByStripeId(ctx, { stripeSubscriptionId })`                                                                                                                                                                                           | Get subscription by Stripe subscription ID                                                                                                                                                                                                                  |
| `listSubscriptions(ctx, { stripeAccountId?, status?, limit? })`                                                                                                                                                                                      | List subscriptions, optionally scoped to a Connect account (use `listSubscriptionsByUser` for per-user filtering)                                                                                                                                           |
| `listSubscriptionsByUser(ctx, { userId, status? })`                                                                                                                                                                                                  | List all subscriptions for a user                                                                                                                                                                                                                           |
| `listSubscriptionsByOrg(ctx, { orgId, status? })`                                                                                                                                                                                                    | List all subscriptions for an organization                                                                                                                                                                                                                  |
| `getActiveSubscription(ctx, { userId, orgId? })`                                                                                                                                                                                                     | Get the active subscription for a user or org                                                                                                                                                                                                               |
| `getTrialStatus(ctx, { subscriptionId })`                                                                                                                                                                                                            | Get trial state for a subscription                                                                                                                                                                                                                          |
| `cancelSubscription(ctx, { stripeSubscriptionId, cancelAtPeriodEnd? })`                                                                                                                                                                              | Cancel subscription immediately or at period end                                                                                                                                                                                                            |
| `reactivateSubscription(ctx, { stripeSubscriptionId })`                                                                                                                                                                                              | Clear scheduled end-of-period cancellation before the subscription terminates                                                                                                                                                                               |
| `updateSubscriptionQuantity(ctx, { stripeSubscriptionId, quantity })`                                                                                                                                                                                | Update subscription seat quantity                                                                                                                                                                                                                           |

#### Several line items in one payment

Payment-mode checkout takes 1 to 20 `lineItems` in place of `stripePriceId` and
`quantity`. Each line needs a `stripePriceId`; `quantity` is a positive integer
and defaults to 1. `createCheckoutSession` and `checkoutRequests.prepare` accept
the same options.

```ts
await stripe.createCheckoutSession(ctx, {
  userId,
  mode: "payment",
  returnUrl,
  lineItems: [
    { stripePriceId: "price_banner" },
    { stripePriceId: "price_newsletter", quantity: 2 },
    { stripePriceId: "price_sidebar", quantity: 3 },
  ],
});
```

When `checkout.session.completed` arrives, the component reads the session's
lines from Stripe and stores them on the payment as `lineItems`, each with
`stripeLineItemId`, `stripePriceId`, `quantity` and `amountTotal`. This covers
single-price payment checkouts too. Stripe does not order that event relative to
`payment_intent.succeeded`, so a payment can briefly exist without `lineItems`,
including inside its `payment.onCreate` trigger. Adding them later does not fire
a payment trigger. A checkout that collects nothing has no payment to store them
on.

- Subscription and setup checkout reject `lineItems`. Subscription checkout also
  rejects `sessionOverrides.line_items` with more than one line.
- The stored checkout session's `priceId` is the first line's price.
- With a fee on a destination charge, `amount` is the total of all lines.

#### Checkout session status

A stored checkout session starts as `open` and ends as `complete` or `expired`.
`checkout.session.completed` and `checkout.session.expired` webhooks keep it
current, including when Stripe expires a session on its own or someone expires it
in the Dashboard. A finished session is never reopened, and a `complete` session
never becomes `expired`. See
[Expired checkout sessions](webhooks.md#expired-checkout-sessions). Existing
webhook endpoints need `checkout.session.expired`
[added once](webhooks.md#adding-new-events-to-an-existing-endpoint).

`paymentStatus` is set by these webhooks and is `paid`, `unpaid` or
`no_payment_required`. A `complete` session can still be `unpaid` while a bank debit
settles; see [Delayed payment methods](webhooks.md#delayed-payment-methods).

#### One-time Checkout statement suffix

`createCheckoutSession` and `checkoutRequests.prepare` accept
`statementDescriptorSuffix?: string` for a one-time card charge made on the
platform account: `mode: "payment"` with no destination, either a plain platform
payment or a multi-recipient `split`. It is sent as
`payment_intent_data.statement_descriptor_suffix`.

```ts
await stripe.createCheckoutSession(ctx, {
  userId,
  stripePriceId,
  mode: "payment",
  returnUrl,
  statementDescriptorSuffix: "ACME STORE",
  idempotencyKey: purchaseKey,
});
```

| Input                                                          | Result                                                                             |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Valid suffix                                                   | Trimmed, then sent; routing, fees, metadata and customer identity do not change    |
| Omitted or `undefined`                                         | Existing behavior: destination charges use the store or platform suffix            |
| Empty, over 22 characters, no letter, or disallowed characters | Refused                                                                            |
| `subscription` or `setup` mode                                 | Refused; [product descriptors](#product-statement-descriptors) cover subscriptions |
| `destinationAccountId` or a single-recipient `split`           | Refused; use the store's stored suffix                                             |

`sessionOverrides.payment_intent_data` still replaces the generated nested object,
and the explicit suffix is then added to it. An override may repeat the same
suffix. A different suffix, `statement_descriptor`, `transfer_data`,
`on_behalf_of`, a `null` `payment_intent_data` or a non-payment `mode` is refused.
A nested override without the explicit option is passed through as before. All
refusals happen before a Checkout Session is created.

The matching Vite server action is `createPlatformChargeCheckout` in
`example/convex/marketplace/checkoutActions.ts`. It is internal: authorize the
buyer, price and suffix on the server instead of accepting a suffix from a browser.

The suffix applies to card payments. Stripe adds the platform's prefix, limits
the complete descriptor to 22 characters, and card issuers can display it
differently. See
[Stripe's descriptor rules](https://docs.stripe.com/get-started/account/statement-descriptors).

### Durable recovery claims

`stripe.costRecovery` is a server-only recovery client backed by the Convex
component. Bookkeeping methods do not use Stripe credentials or move money.
Invoice methods use the configured Stripe client and must run in an action.
Your host authenticates the
caller, approves which costs are owed, authorizes the account and recovery scope,
and verifies provider outcomes before confirming collection. A recovery scope is
an application-defined liability boundary, such as one store. Amounts are signed
integer minor units and currencies never mix.

```ts
const recovery = stripe.costRecovery;
const scope = {
  accountId: sellerAccountId,
  scopeKey: storeId,
  currency: "usd",
};
await recovery.recordClaim(ctx, {
  ...scope,
  claimKey: `cost:${chargeId}`,
  sourceChargeId: chargeId,
  sourceGross: originalGross,
  sourceProcessingFee: originalProviderFee,
  amountDue: approvedCumulativeCost,
  revision: durableObservationRevision,
});
const result = await recovery.reserve(ctx, {
  ...scope,
  groupKey: `settlement:${fundingChargeId}`,
  operationKey: `settlement:${fundingChargeId}:batch:1`,
  sourceKind: "settlement",
  sourceId: fundingChargeId,
  sourceGross: fundingGross,
  sourceProcessingFee: fundingProviderFee,
  maxDebit: availableSellerEarnings,
  maxCredit: approvedCreditBudget,
});
```

Claims retain their original charge, account, scope, currency, gross and provider
fee. Replays of the same revision must have the same amount; lower revisions are
ignored. The host must assign durable, monotonically increasing observation
revisions from authoritative reconciliation, not an unordered event arrival
counter. Use `getClaim(ctx, { claimKey })` to capture the prior revision before
reading provider state, then propose the next revision. On a conflicting revision,
retry the full provider reconciliation, rather than incrementing the revision of
an already-stale snapshot. Later provider observations update cumulative `amountDue`, including
signed credits, without erasing collected or reserved history. Claim keys beginning
with `rollback:` are reserved by the package.

Reservations use maintained totals across all claims, so a credit beyond the
first history page still reduces the recoverable amount. Each call allocates at
most 100 claims. Repeat with distinct, durable batch operation keys in the same
group until `seal(ctx, { groupKey })` succeeds. The group's debit/credit budgets
apply across all batches. A group identifies exactly one external money boundary;
only one group per account/scope/currency may remain pending. Retry the same batch
key to recover the same allocation after a timeout or host write failure.

Seal before any provider side effect. New claim observations can require another
batch before sealing; observations after sealing remain owed or credited for a
later group. After verifying the provider's final result, call
`finish(ctx, { groupKey, outcome: "collect" | "release" })`. Completion processes
at most ten reservations per call, each with at most 100 claims. Repeat while
`isDone` is false using separate action/job invocations when needed to respect
Convex transaction limits. Completion is idempotent; a collected group cannot be
released or reused with another outcome. Do not release an unknown provider
outcome just because a request timed out. An unpaid invoice must stay reserved
until its verified payment or cancellation policy resolves it.

For a collected settlement group whose funding sale is later returned, call
`rollback(ctx, { groupKey, returnedPrincipal, revision })` with the authorized
cumulative principal. This records a separate, source-linked rollback claim,
preserves the original costs and collection history, and rounds positive and
negative amounts symmetrically. Reinstated principal can reduce the rollback
again with a newer revision. This bookkeeping operation does not refund or
reverse a transfer. For invoice groups, use the verified funding adapter below;
do not invent invoice payment allocations.

Use `balance(ctx, scope)` for exact maintained totals and
`listClaims(ctx, { ...scope, limit, cursor })` for paginated history. `getClaim`, `getGroup` and
`getReservation` resume durable workflows. Integrate these server callbacks with
the existing unstyled React `CostRecovery` display. These bookkeeping APIs leave
consent, provider fee policy and entitlement changes in the host.

The example uses these package calls for sale reservations, verified collection,
monthly invoice adjustments and source observations. Its host stores source and
display metadata; financial totals come from the component. `CostRecovery` accepts
an optional `reservedAmount` to distinguish reservations from collected money,
while preserving the legacy `invoicedAmount` input. See the example README for
cutover constraints and the sandbox renewal acceptance procedure.

### Atomic recovery preparation

Call `stripe.costRecovery.prepareGroup(ctx, { ...groupOptions, limit: 100 })`
after authorizing the account, scope, currency, source and debit/credit policy.
Each call reserves at most one batch and seals the completed target in the same
component mutation. It returns `{ status: "prepared", group, isDone }`. Continue
with unchanged group options while `isDone` is false; do not run provider effects
until it is true. Sealed or finished replay returns the saved group without
another reservation. Batch identities use a persisted sequence, independent of
pending or completed reservation counts. The optional limit must be 1 through
100 and can change between bounded calls.

A competing boundary returns `{ status: "conflict", reason: "scope_busy",
retryable: false }`. Changed group identity or a legacy operation-key collision
returns `identity_changed`; invalid scope or policy returns `rejected`. These
outcomes do not reserve anything. Read current state and let host policy decide
what to do; conflicts are not automatic retries. Existing `reserve`, `seal` and
`finish` methods remain available. Host reporting and provider execution remain
separate from preparation.

### Importing opening recovery balances

When moving an existing ledger into the component, your server can call
`stripe.costRecovery.importClaim(ctx, { ...observation, operationKey, collectedAmount })`.
The observation includes the authorized account/scope/currency, original charge,
gross and processing fee, approved cumulative amount due and a durable revision.
`collectedAmount` is the signed amount already verified as collected before the
cutover. The component retains that opening snapshot and computes outstanding as
amount due minus the imported collection. It does not create a Stripe payment.

Quiesce the old ledger's writers and verify its invoice and payout outcomes first.
An unpaid invoice is a reservation, not a collection; an unknown provider outcome
must stay held until reconciled. Do not import those amounts as collected or
silently release them. Authorize source identity and original provider economics
in the host before invoking this server-only bookkeeping operation.

Use one stable import operation key per claim. A replay returns the current claim
even after later observations or collections, without resetting its opening
amount. Changing the opening snapshot or source binding, reusing an operation key
for another claim, importing over a normal live claim, or introducing a new
opening balance while the scope has a pending external recovery group is rejected.
Signed credit collections and currencies stay separate. New observations continue
through `recordClaim` with newer durable revisions.

### Invoice recovery adjustments

After authorizing the seller, invoice and liability scope, reserve with
`sourceKind: "invoice"` and `sourceId: invoiceId`. Allocate bounded batches and
seal the group before calling Stripe. Then attach exactly one signed adjustment
for the entire group:

```ts
const receipt = await recovery.attachInvoice(ctx, { ...scope, groupKey });
// Invoke from your invoice lifecycle reconciliation, and repeat bounded completion
// until isDone after payment or release.
const result = await recovery.reconcileInvoice(ctx, {
  ...scope,
  groupKey,
  releaseUncollectible: false,
});
```

The invoice must belong to the authorized customer account, use the same currency,
and be draft before a new item is created. The package stores its stable group
identity before the provider call, uses that identity as the idempotency key and
item metadata, and persists the resulting item ID. Every retry scans all items
on that exact invoice, recovering a successful creation even if the subsequent
database write failed or the provider idempotency key expired. A bound item that
has been deleted, changed or duplicated requires reconciliation; the package
never silently recreates it. Negative adjustments are credits. Items are not
discountable.

Your host must durably serialize provider operations for each group, including
attachment and any calls that finish or release it. Never release a reservation
after a timeout or unknown provider outcome. Draft and open invoices retain their
reservations, blocking recovery from a second payout. A verified paid invoice
commits collection; a verified void releases the obligation for a future boundary.
If an invoice is voided before its adjustment was attached, reconciliation releases
an unbound sealed group only after scanning every item on that exact invoice.
The receipt then has `invoiceItemId: null`. A missing previously bound item, or
an absent adjustment on a paid or unpaid invoice, remains an error and keeps
reservations held.
Uncollectible invoices stay reserved unless your explicit host policy passes
`releaseUncollectible: true`. Do not use that policy while another process might
retry payment on the original invoice. Subscription cancellation alone does not
prove its invoices were voided. These methods never attempt card fallback or
change a payout schedule.

For a collected invoice fully funded by one PaymentIntent, call
`rollbackInvoice(ctx, { ...scope, groupKey, revision })`. It checks the paid
invoice, completely paginates its payments, verifies the funding charge and its
refund/dispute transactions, retains the original funding economics, and records
a separate proportional rollback claim. Use a durable revision captured before
provider reconciliation, and retry the full read on revision conflicts. Original
cost claims remain intact. Multiple payments, partial allocations, mixed customer
credits and non-PaymentIntent funding return
`{ status: "not_ready", reason: "invoice_funding_allocation_required" }` without
changing claims. Provider processing costs can also return their documented
not-ready reasons. Those cases need a host-approved allocation policy rather than
guessed amounts. Invoice integration in the example is a separate migration.

Provider methods preserve the configured API version and propagate Stripe errors.
See Stripe's [invoice item creation](https://docs.stripe.com/api/invoiceitems/create)
and [invoice item pagination](https://docs.stripe.com/api/invoiceitems/list).

### Refund and dispute processing costs

`getProcessingCostContext(ctx, { paymentIntentId, stripeAccountId? })` reads
provider costs for an authorized payment, including refunded and disputed
charges. Authorize both the payment and optional connected-account namespace in
your host. The client preserves its configured API version and provider errors;
it does not settle a sale, move money, create debt or decide which costs a seller
owes. The example's cost adapter uses this method while keeping its billing policy
in the application.

A `ready` result contains every refund and dispute, source-linked balance
transactions, signed fee adjustments and provider amounts in integer minor units.
Dates are milliseconds. `processingFee` is the original charge balance
transaction's total provider-reported fee, which can include application fees on
direct charges. Each transaction exposes `feeDetails` so your approved policy can
distinguish processor, application and other fees. A null breakdown means provider
details were unavailable; the reported total remains authoritative. Negative fee
adjustments remain credits. Failed refunds include their failure reversal instead
of counting their principal as returned.

`principalReturned` caps the combined economic refund/dispute principal at the
original gross amount. Raw signed provider transactions remain intact, including
any overlapping debits, and are not a seller debt calculation. A won dispute with
an unreinstated principal withdrawal is `not_ready`. Pending refunds, missing cost
transactions or different settlement currencies also return an explicit
`not_ready` reason instead of estimated or mixed-currency totals. Provider
pagination errors throw rather than returning partial data. Retry delayed
provider data; resolve currency conversion through an explicit host policy.

See Stripe's [balance transaction fields](https://docs.stripe.com/api/balance_transactions/object)
and [refund failure reversals](https://docs.stripe.com/api/refunds/object).

### Optional balance-funded subscriptions

Balance funding requires an eligible connected account and Stripe's Accounts v2
balance-payment preview. It is separate from non-Connect customer-only Accounts
v2 eligibility. Keep your normal client on GA; construct a separate client with
`stripeApiVersion: STRIPE_CUSTOMER_PREVIEW_API_VERSION` for this optional feature.
`getBalanceFundingCapability()` reports whether that client is explicitly
configured. It does not claim the account has provider approval; Stripe validates
eligibility when preparing the payment method.

After authenticating the seller, authorizing the subscription, and recording
explicit recurring-debit consent in your own database:

```ts
const preparation = await balanceStripe.prepareBalanceFunding(ctx, {
  customerAccount: authorizedSellerAccountId,
  stripeSubscriptionId: authorizedSubscriptionId,
  consent: true,
  idempotencyKey: durablePreparationRequestId,
});
// Persist this immutable server-side record BEFORE enabling balance payments.
await savePreparationAndConsent(preparation);
await balanceStripe.setBalanceFunding(ctx, {
  preparation,
  enabled: true,
  consent: true,
  idempotencyKey: durableEnableRequestId,
});
// Opt-out restores the previous default method and payment-method types.
await balanceStripe.setBalanceFunding(ctx, {
  preparation: await loadPersistedPreparation(),
  enabled: false,
  idempotencyKey: durableDisableRequestId,
});
```

`prepareBalanceFunding` creates/attaches a `stripe_balance` method and captures
the prior subscription settings without changing them. `setBalanceFunding`
checks subscription ownership and payment-method ownership, then changes the
settings or recognizes that the requested state already exists. Null prior
settings restore inheritance from the customer's settings. External source
changes cause an error instead of being overwritten. Provider errors are
preserved. Never accept restoration records or account IDs from an unauthenticated
browser as authority.

The example now uses component-owned
[`balanceFundingWorkflow`](balance-funding-workflow.md) for preparation,
apply, receipts and reconciliation. Its host adapter keeps consent and request
references; it no longer writes a second financial operation ledger. Existing
example installations should follow the
[cutover runbook](example-balance-funding-cutover.md) before retiring legacy
records. The stateless methods above remain supported.

When using those stateless methods, serialize changes per subscription in the host. Persist the operation identity
before the provider call, reuse it after a timeout or host write failure, and use
a new identity for each later enable/disable cycle. An unfinished operation must prevent an opposite change from racing it; retry
the pending change first. Preserve the preparation through retries. Keys must be
nonempty, contain no line breaks, and be at most 247 characters because the package
adds phase suffixes. Stripe's idempotency retention window still applies.

Only eligible processing earnings can fund these subscriptions; top-ups cannot.
Insufficient available balance in the invoice currency fails payment and does not
automatically charge a saved card. Handle `invoice.payment_failed` in your host
and offer an explicit alternate-method recovery flow. These operations neither
pay an overdue invoice nor change payout schedules. See Stripe's
[balance-payment eligibility, approval and recovery guidance](https://docs.stripe.com/payments/pay-with-balance).

### Upcoming invoice preview

Authorize the customer account and subscription in your host action, then call
`stripe.getUpcomingInvoicePreview(ctx, { customerAccount, stripeSubscriptionId })`.
The method verifies that the subscription belongs to that account and uses your
configured Stripe API version. It retrieves every invoice line, returns integer
minor-unit amounts and millisecond timestamps, and preserves Stripe errors,
including unavailable previews. Failed pagination throws instead of returning a
partial estimate. `nextBillingAt` uses Stripe's next payment attempt, trial end,
or earliest subscription-item renewal date, in that order.

Pass the result through an authenticated callback to the React `InvoiceEstimate`
component. It displays the provider `total` without summing line amounts. Totals
can include discounts, tax or credits; `amountDue` can differ from `total` because
of customer balances. Previews are estimates, not payable invoices. Application
recovery costs and credits remain host-owned policy. See Stripe's
[invoice preview documentation](https://docs.stripe.com/api/invoices/create_preview).

### Invoice, Payment Method, and Payout

| Method                                                                               | Description                                                                                |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `getInvoice(ctx, { stripeInvoiceId })`                                               | Get invoice by Stripe invoice ID                                                           |
| `getInvoiceByStripeId(ctx, { stripeInvoiceId })`                                     | Alias for getInvoice                                                                       |
| `listInvoices(ctx, { stripeAccountId?, userId?, subscriptionId?, status?, limit? })` | List invoices with optional filters                                                        |
| `listInvoicesByUser(ctx, { userId })`                                                | List all invoices for a user                                                               |
| `getInvoiceFromStripe(ctx, { stripeInvoiceId })`                                     | Fetch latest invoice data directly from Stripe                                             |
| `getUpcomingInvoicePreview(ctx, { customerAccount, stripeSubscriptionId })`          | Preview the next invoice with complete lines, provider totals and millisecond dates        |
| `listPaymentMethods(ctx, { stripeCustomerId, type? })`                               | List saved payment methods                                                                 |
| `attachPaymentMethod(ctx, { paymentMethodId, stripeCustomerId })`                    | Attach a payment method to a customer account                                              |
| `detachPaymentMethod(ctx, { paymentMethodId })`                                      | Detach a payment method                                                                    |
| `setDefaultPaymentMethod(ctx, { stripeAccountId, paymentMethodId })`                 | Not supported for V2 accounts — throws with guidance to use `createBillingPortalSession()` |
| `createBillingPortalSession(ctx, { stripeAccountId, returnUrl })`                    | Create a Stripe billing portal session URL                                                 |
| `createPayout(ctx, { stripeAccountId, amount, currency?, metadata? })`               | Create a payout for a Connect account                                                      |
| `getPayout(ctx, { payoutId })`                                                       | Get payout by component document ID                                                        |
| `listPayouts(ctx, { stripeAccountId?, status?, limit? })`                            | List payouts with optional filters                                                         |

### Refund and Dispute

| Method                                                                                                                                                   | Description                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createRefund(ctx, { stripePaymentIntentId?, stripeChargeId?, amount?, reason?, metadata?, stripeAccountId?, refundApplicationFee?, reverseTransfer? })` | Issue a refund (provide a payment intent or charge); returns/reverses the platform fee and destination transfer by default; synced via `refund.created`/`.updated` |
| `getRefundByStripeId(ctx, { stripeRefundId })`                                                                                                           | Get a refund by Stripe refund ID                                                                                                                                   |
| `listRefunds(ctx, { stripeAccountId?, stripePaymentIntentId?, status?, limit? })`                                                                        | List refunds with optional filters                                                                                                                                 |
| `paginateRefunds(ctx, { paginationOpts, stripeAccountId?, stripePaymentIntentId?, status? })`                                                            | Added after 0.16.0: bounded newest-first refund cursor pages with conjunctive host-authorized scopes; verify release before adoption                               |
| `getDisputeByStripeId(ctx, { stripeDisputeId })`                                                                                                         | Get a dispute by Stripe dispute ID                                                                                                                                 |
| `getDisputeWithCountdown(ctx, { stripeDisputeId })`                                                                                                      | Get a dispute plus its evidence-due countdown (`daysRemaining`, `isOverdue`)                                                                                       |
| `listDisputes(ctx, { stripeAccountId?, stripePaymentIntentId?, status?, limit? })`                                                                       | List disputes with optional filters                                                                                                                                |
| `uploadDisputeEvidence(ctx, { stripeDisputeId, actor, field, file, stripeAccountId? })`                                                                  | Since 0.14.0: validate and upload file bytes, then attach the returned file ID to an authorized dispute draft; never submits                                       |
| `updateDispute(ctx, { stripeDisputeId, evidence?, metadata?, submit?, stripeAccountId? })`                                                               | Submit/stage dispute evidence (`submit: true` finalizes the response)                                                                                              |
| `closeDispute(ctx, { stripeDisputeId, stripeAccountId? })`                                                                                               | Accept a dispute (concede the chargeback) — irreversible                                                                                                           |
| `reverseTransfers(ctx, { sourceChargeId, percent?, amount?, operationId? })`                                                                             | Reverse split/destination transfers for a charge (the primitive behind automatic dispute clawback; also callable manually)                                         |

`uploadDisputeEvidence` shipped in [0.14.0](https://github.com/FantasticDevHQ/better-stripe/releases/tag/v0.14.0).
Call it from an authenticated server adapter with a session-derived actor. A seller
can upload only for a dispute whose sale belongs to their merchant account.

```ts
const { stripeFileId } = await stripe.uploadDisputeEvidence(ctx, {
  stripeDisputeId,
  actor: { type: "seller", accountId: authorizedSellerAccountId },
  field: "customer_communication",
  file: {
    data: evidenceBytes, // Uint8Array loaded from authorized private storage
    name: "communication.pdf",
    type: "application/pdf",
  },
});
```

The API accepts nonempty PDF, JPEG or PNG bytes up to 5,000,000 bytes, with a
matching MIME type and file signature. Stripe validates the complete document.
Authorization runs before upload and again before attachment. Only the returned
provider file ID is bound to the chosen evidence field, with explicit
`submit: false`. The result contains `stripeFileId` and `stripeDisputeId` after
attachment succeeds. Use a separate authorized `updateDispute` call with
`submit: true` when the user explicitly finalizes evidence.

The optional `stripeAccountId` identifies the provider account owning the charge;
it is distinct from the seller actor. Resolve it server-side. Do not accept
browser-provided actors or file IDs as authorization. See the
[upload workflow guide](react-workflows.md#dispute-evidence-uploads-and-onboarding-navigation)
for errors, retries and storage/transport limits.

Refunds denormalize cumulative state onto the linked `payments` row (`refundedAmount`, `refundStatus: "partially_refunded" | "fully_refunded"`) so "is this payment whole?" is a single read.

### Operational

| Method                                                                                    | Description                                                                          |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `syncAllAccounts(ctx)`                                                                    | Sync all V2 accounts from Stripe to component DB                                     |
| `syncAllProducts(ctx)`                                                                    | Sync all products and prices from Stripe                                             |
| `syncAllSubscriptions(ctx)`                                                               | Sync all subscriptions from Stripe                                                   |
| `setupEventDestination(ctx, { url, eventPayload?, name?, description?, enabledEvents? })` | Create or update a V2 event destination (snapshot or thin)                           |
| `listEventDestinations(ctx, { limit? })`                                                  | List all V2 event destinations                                                       |
| `listWebhookEndpoints(ctx, { limit? })`                                                   | List V1 webhook endpoints                                                            |
| `createWebhookEndpoint(ctx, { url, description?, enabledEvents? })`                       | Create a V1 webhook endpoint                                                         |
| `listWebhookEvents(ctx, { eventType?, status?, limit? })`                                 | List webhook-ledger rows, most recent first                                          |
| `pruneWebhookEvents(ctx, { olderThanMs?, limit? })`                                       | Delete one batch of old terminal webhook-ledger rows; returns `{ deleted, hasMore }` |
| `clearAll(ctx)`                                                                           | Dev/test reset: delete every component row. Test-mode keys only                      |
| `webhookHandlers()`                                                                       | Returns the `{ syncWebhook, asyncWebhook }` pair to export from a Convex module      |

`setupEventDestination` with `eventPayload: "snapshot"` subscribes to
`BETTER_STRIPE_WEBHOOK_EVENTS`. Run it again after an upgrade to add newly supported
events to the same endpoint. To receive any other Stripe event, pass
`enabledEvents: [...BETTER_STRIPE_WEBHOOK_EVENTS, "customer.updated"]`; the list you
pass replaces the default. Default events either update a component table or are
passthrough events (`BETTER_STRIPE_PASSTHROUGH_EVENTS`), such as
`subscription_schedule.updated` and `setup_intent.succeeded`. Both kinds reach your
`onEvent` and `events[type]` callbacks. See
[How an event reaches your app](webhooks.md#how-an-event-reaches-your-app) and the
[event reference](webhooks.md#supported-events).

`pruneWebhookEvents` defaults to a 30-day retention window and 500 rows per
call, rejects a window under three days, and clamps `limit` to 1,000. Loop while
`hasMore` from a scheduled function; see
[Ledger retention](webhooks.md#ledger-retention).

`clearAll` is destructive and irreversible. The component refuses it unless its
`STRIPE_SECRET_KEY` starts with `sk_test_` or `rk_test_`; a live key, any other
value, or a missing key throws an error that names the reason, before any row is
read or deleted. It also still refuses while payout restoration records, payout
claims, in-flight payouts or unresolved affiliate operations exist.

### Standalone Function

| Function                                   | Description                                                |
| ------------------------------------------ | ---------------------------------------------------------- |
| `registerRoutes(http, component, options)` | Register the webhook HTTP endpoint on a Convex HTTP router |

## Verified settlement and payout APIs

`getVerifiedSale`, `allocateSale`, `selectCommissionInvoice`, and `settleSale`
provide verified fees, fee-first allocations, durable subscription commission
terms, and recoverable execution through the component's existing transfer ledger.
`getPayoutSnapshot` supplies per-currency balances, real cursor history, and
explicitly bounded upcoming payout data. See [settlement and payout contracts](settlement.md)
for authorization, recovery, migration, and provider limitations.

Account creation (`createAccount`, `getOrCreateAccount`, `ensureCustomerAccount`),
`createCheckoutSession`, `createProduct`, and `createPrice` accept an optional `idempotencyKey`. Use one stable
account-creation key per logical account and a distinct key per checkout order.
For catalog edits, persist a request key for the logical product or immutable
price version. Retry identical parameters with the same key after a provider or
component persistence failure. Use a new key when the price amount or other
creation parameters change. Creating a new Price does not migrate existing
subscriptions; they retain their prior price until the host explicitly changes
them. Never reuse a version key for different parameters.

`updateProduct` and `deactivateProduct` also accept an optional `idempotencyKey`,
including through the example's product actions. It is a Stripe request option,
not product metadata. Persist one key for an intentional SET and reuse it only
for identical provider parameters; a later intentional change needs a new key.
Omitting it preserves Stripe SDK behavior, including automatic retry keys.

For these v1 product POSTs, Stripe retains the first executed response, including
`500` failures. A concurrent execution conflict does not establish completion;
the SDK preserves that error. Keys may be removed after at least 24 hours, and a
subsequent reuse can execute again. The host must bound retries before that
window, retain unresolved operations beyond its cutoff, and serialize conflicting
business operations itself. This option does not provide a host command ledger
or an unlimited exactly-once guarantee. Provider errors never trigger a new-key
retry in these methods. See [Stripe's idempotency contract](https://docs.stripe.com/api/idempotent_requests).

React `Checkout` preserves its request ID through retries; your server must
forward that identity as the SDK request option. Persist it in the host order
for recovery across reloads. Omission retains the previous SDK behavior.

Keys must be nonempty, at most 255 characters, and contain no sensitive data.
Reuse a key only with identical parameters. Stripe v1 Checkout keys can be pruned
after 24 hours; Accounts v2 deduplicates within 30 days. Maintain durable order and
account mappings beyond those windows, and reconcile ambiguous provider results
before retrying an expired key. See [v1 idempotency](https://docs.stripe.com/api/idempotent_requests)
and [v2 request semantics](https://docs.stripe.com/api-v2-overview).

`getCheckoutSessionFromStripe`, `getSubscriptionFromStripe`, and `getCouponFromStripe` read
current provider objects rather than cached component records. They are server
APIs: authorize each resource and return only the fields your browser needs.
Subscription upserts accept Stripe's `incomplete_expired` terminal status.

### One-time intents and saved-card setup

`createPaymentIntent(ctx, { userId, customerAccount?, stripePriceId,
idempotencyKey, receiptEmail?, metadata? })` creates a card-only, platform
PaymentIntent by default. Set `paymentMethods: "automatic"` to let Stripe select
compatible methods, as in the example. It retrieves the platform price and expanded product from Stripe,
rejects inactive products/prices, recurring and nonpositive/nonfixed prices, and
derives amount and currency from the provider price. It returns only
`{ paymentIntentId, clientSecret }`. Omit `customerAccount` for a host-authorized
guest purchase. Existing Checkout Sessions integrations remain available.

`createSetupIntent(ctx, { userId, customerAccount, usage, consent: true,
idempotencyKey, metadata? })` provisions a card-only SetupIntent for a V2 customer
account, returning only `{ setupIntentId, clientSecret }`. Explicitly choose
`on_session` or `off_session` and record consent to that usage before provisioning.
Confirmation attaches the saved card after required authentication; it does not
set a subscription default. `SaveCard` from the React entrypoint supplies an
unstyled Payment Element workflow. See the [React guide](react-workflows.md#save-a-card-through-setupintent-confirmation).

Both APIs require caller idempotency keys. Persist logical request identity and
immutable inputs on the server, bind keys to the authenticated customer and
operation, and reuse the same key on retries. Stripe's bounded idempotency window
is not a durable order store. Authenticate in the host adapter, authorize the
selected price/product and customer, and supply server-selected metadata. The
package checks a supplied customer account's persisted `userId` ownership,
protects its own attribution keys and strips the reserved `bs*` namespace. Never
accept browser-provided amounts, user IDs or metadata as authorization.

When your server must decide whether a payment may complete, for example while a
short hold is active, use `paymentControl.prepare` to create an unconfirmed,
card-only PaymentIntent without a client secret, then `paymentControl.confirm`
to confirm it on the server from a Stripe.js ConfirmationToken, with a deadline
checked before the request is sent. Use
`paymentControl.cancel`, `paymentControl.getState` and
`paymentControl.expireCheckoutSession` to cancel a payment, read its live state,
or expire an open Checkout Session, idempotently. Pass `offSession: true` to
`paymentControl.confirm` to charge a saved card while the customer is absent. See
[Server-gated payments](server-gated-payments.md).

Grant paid access only after the existing verified webhook/settlement flow.
Creation and browser confirmation are not settlement proof. Customer-account
operations require Accounts v2 support in the sandbox or merchant account; the
[customer preview guide](accounts-v2-preview.md) explains eligibility.

#### Live sandbox verification, 2026-10-15

The public intent APIs and `SaveCard` passed real Stripe test-mode verification
at commit `332d49c`, merged in [PR #166](https://github.com/FantasticDevHQ/better-stripe/pull/166).
Browser 3DS failure, retry on the same SetupIntent, and successful authentication
passed. A card saved for `off_session` use then succeeded on a later PaymentIntent;
all successful test payments were refunded. Provider checks also covered customer
ownership, redisplay permission, idempotent retries and declines.

The initial `non_connect_platform_accounts_v2_access_blocked` error was resolved
by enabling Connect in the intended Connect test sandbox. The browser flow used
`2026-09-30.endive`; separate API checks also passed on `2026-09-30.preview`.
This does not establish customer-only preview eligibility for another account.
See the [sandbox setup findings](accounts-v2-preview.md#connect-sandbox-setup-findings-2026-10-15),
[authentication and reuse results](react-workflows.md#live-authentication-and-reuse-results-2026-10-15),
and [uploaded screenshots and provider records](https://github.com/FantasticDevHQ/better-stripe/pull/166#issuecomment-6185124292).

## Reversal history and revision maintenance

`stripe.reversalObservations` reads original claimed-slice history and maintains a bounded diagnostic index. Its physical operation references survive release/deletion and distinguish reuse of a business operation ID. Exact bucket/owner pages, original/latest payloads and generation-aware continuation remain unknown coverage. These methods do not execute reversals, certify current ownership or authorize closure. See [financial observations](financial-observations.md#claimed-reversal-slice-history).

`stripe.payoutRevisionMigration` exposes trusted-host `activateAccount`, `begin`, `resume`, `get` and `results`. Existing destinations keep legacy revision authority until explicitly activated. Activation and inventory are bounded storage maintenance, with held outcomes for ambiguous or unrepresentable legacy authority. Installing the package does not run a migration. See the [migration guide](payout-revision-migration.md) before relying on the tested large-operation path or changing component versions.

### Strict catalog identity

`getProductIdentity(ctx, { stripeProductId })` and
`getPriceIdentity(ctx, { stripePriceId })` return the public discriminated types
`ProductIdentityResult` and `PriceIdentityResult`. They distinguish `missing`,
`unique` with the actual cached row, and `ambiguous`, using at most two indexed
row reads and no Stripe request. The [read contract](read-contracts.md#bounded-product-and-price-identity)
explains duplicate handling and the host authorization boundary. Existing
provider-ID getters keep their first-row semantics.

## Native metered billing

`stripe.usage` groups the shared ledger/delivery APIs and all three model
controllers. Start with [typed model recipes](metered-usage.md) and
[setup](metering-setup.md). Follow the domain contracts for [catalog](usage-catalog.md),
[subscriptions](usage-subscriptions.md), [ledger](usage-ledger.md),
[delivery](usage-delivery.md), [observations](usage-observations.md),
[allowances/limits](usage-limits.md), [paid credits](usage-credits.md),
[corrections](usage-corrections.md) and [settlement](usage-settlement.md).
These are trusted host APIs. Browser-selected payer, realm, meter or provider
references do not establish authorization.

### Confirm a specific subscription update

`createBillingPortalSession` accepts an optional `flowData` typed as
`BillingPortalSubscriptionUpdateFlow` from the package's main export:

```ts
const portal = await stripe.createBillingPortalSession(ctx, {
  stripeAccountId: authorizedCustomerAccountId,
  connectedAccountId: authorizedConnectedAccountId, // omit for platform scope
  configurationId: serverSelectedConfigurationId,
  returnUrl: authorizedBillingUrl,
  flowData: {
    type: "subscription_update_confirm",
    subscription_update_confirm: {
      subscription: authorizedOriginalSubscriptionId,
      items: [
        { id: authorizedExistingItemId, price: serverAllowedTargetPriceId },
      ],
    },
    after_completion: {
      type: "redirect",
      redirect: { return_url: authorizedCompletionUrl },
    },
  },
});
```

The SDK validates the supported shape, copies its scalar values before awaiting
Stripe, and retrieves the exact original subscription in the same connected-account
scope as session creation. It requires the original customer account and a complete
single-item subscription containing the requested item. It rejects multi-item
subscriptions, partial item pages and mismatches before creating a session. A failed
read never falls back to an account-wide portal. Omitting `flowData` preserves the
ordinary portal without an additional subscription read.

These resource checks do not authenticate a caller or authorize a target price,
quantity, portal configuration or redirect. The host must establish each policy
before calling. Account customer and connected-account scope are distinct. Stripe's
account/version and portal feature restrictions still apply; one transport response
is not a guarantee of provider support. Stripe presents the actual confirmation,
amount, proration and effective timing under the chosen configuration. The SDK does
not quote or apply a separate price change.

The existing `BillingPortal` React workflow accepts the host's `createSession`
callback. Include actor, original subscription and target in its `scopeKey`; current
success navigates through `onNavigate`, while completion after scope change/unmount
does not navigate. `open()` still resolves to `true` or `undefined`. Errors remain in
workflow state. A returned session URL or completion redirect does not prove a paid
invoice, update access, award a commission or replace verified lifecycle processing.
Durable retry identity and safe reissue policy are separate from this API.

### Retain a caller-owned portal request

Use `prepareBillingPortalSessionRequestIdentity` from the main export to bind a
caller-generated key to the complete normalized portal request. Persist the
returned `{ key, binding }` and immutable authorized options **before** the first
session creation. Reuse that pair after a timeout, duplicate invocation or lost
response:

```ts
import { prepareBillingPortalSessionRequestIdentity } from "@fantastic.dev/better-stripe";

// The host authorizes and stores these options with the authenticated operation.
const options = {
  stripeAccountId: authorizedCustomerAccountId,
  connectedAccountId: authorizedConnectedAccountId,
  configurationId: serverSelectedConfigurationId,
  returnUrl: authorizedBillingUrl,
  // Include the same supported flowData here for a targeted confirmation.
};
const requestIdentity = prepareBillingPortalSessionRequestIdentity(
  options,
  callerOwnedOperationKey,
);
// Persist options + requestIdentity in the host's durable operation store here.
const portal = await stripe.createBillingPortalSession(ctx, {
  ...options,
  requestIdentity,
});
```

The binding includes the customer account, effective connected-account scope,
configuration, return URL and complete targeted flow, including quantity and
completion behavior when supplied. It is opaque, versioned and JSON-serializable.
The SDK rejects a changed binding before a provider request. Keys must be nonblank,
at most 255 characters and contain no carriage return or newline. Keep personal
information out of keys. The helper does not reserve a key, authenticate ownership
or remember earlier calls. A host can deliberately create another binding with the
same key; Stripe's conflict remains visible. A fixed configuration ID binds that
reference, not mutable provider configuration contents or default policy.

Each provider request in session creation makes one SDK transport attempt,
including the original subscription read for a targeted flow. Automatic provider retries are
disabled, including Stripe's special closed-connection retry. A transport failure
can still mean Stripe processed the request. Provider errors retain their safe
type/code; no error silently rotates the key, reissues a session or returns a
locally cached URL. Omitting `requestIdentity` leaves caller-owned retry protection
opt-in. The underlying Stripe client can generate a fresh per-invocation POST key;
that does not provide identity across separate SDK calls.

[Stripe's API v1 idempotency rules](https://docs.stripe.com/api/idempotent_requests)
apply. Once execution starts, Stripe retains the first response, including errors.
Validation and concurrent-request conflicts may not be saved. Keys may be pruned
after at least 24 hours; reuse after pruning can create a new resource. This is no
permanent replay guarantee. [Portal URLs are short-lived](https://docs.stripe.com/api/customer_portal/sessions).
The public portal reference exposes creation without a retrieve/list endpoint;
the SDK supplies no automatic lost-response reconciliation. Do not rotate an
identity automatically because a URL expired or a result is unknown. The host owns authenticated operation storage, concurrency, retry age,
reconciliation and deliberate new-request decisions. A new portal session never
proves a subscription change, payment or entitlement.

The React `BillingPortal` callback stays application-owned. Retain the identity
outside the component so retries and remounts reuse it. Persist it before calling
the server action, and include actor, original subscription and target in the
workflow scope. Recheck that scope after any awaited preparation and before
dispatch. The workflow suppresses stale navigation; it cannot undo a server request
already sent. The seller-plan example demonstrates this with read-only
`prepareManage`, a preconfigured server policy and per-tab `sessionStorage`.
Its explicit **Start a new billing request** button begins another operation.
Browser storage, persona selection and its conservative 23-hour retry cutoff are
demo choices; production hosts need durable authenticated storage and an explicit
policy for unknown outcomes.

### Configure an attached renewal schedule

`BetterStripe` from `@fantastic.dev/better-stripe/node` exposes
`configureRenewalSchedule(ctx, { operationId, requestBinding, authorizationQuery })`.
Prepare its caller-owned identity with `prepareRenewalConfigurationOperation`.
It requires the same live SDK instance/action and original deadline as a successful
attachment, configures the exact retained schedule with at most one provider POST,
and retains the configure ACK bound to that attachment. `configure_acknowledged`
is an owned response acknowledgement, without a pending/effective claim. Use
[`observeRenewalPriceReplacement`](#observe-a-renewal-price-replacement) for that.

The initial platform test-mode Endive profile excludes flexible billing,
calendar-edge anchors, changed cadence/currency, discounts, active trials,
scheduled cancellation, paused subscriptions, metered/multiple items, pending
updates, billing thresholds, enabled managed payments, nondefault trial settings,
non-null `application_fee_percent` including zero, non-null schedule default sources,
and unknown phase/default fields. Supported settings must pass lossless mapping
and inheritance checks. See [configuration and detailed limits](./renewal-configuration.md)
for host authorization, identity retention, supported inactive defaults, journal
readback and unknown/timeout rules.

### Replay a retained renewal operation

`BetterStripe` from `@fantastic.dev/better-stripe/node` exposes
`replayRenewalOperation(ctx, { operationId, requestBinding, authorizationQuery })`.
It sends one retained attach or configure request a second time, at most once ever,
with its original path, body, API version and idempotency key. It needs no live SDK
instance from the first attempt. Nothing calls it automatically.

Read what is retained first with the component query
`renewalOperations.queries.readOperationStatus({ operationId })`. It returns `null`
for an unknown operation, otherwise `operationId`, `stage`, `requestBinding`,
`attemptId`, `status` (`prepared`, `reserved`, `unknown`, `response_retained`,
`acknowledged` or `refused`), `refusal` and `replay: { used, opensAtMs, closesAtMs }`.

The authorization query must return exactly `true`. It receives
`capability: "renewal_replay_v1"`, `stage`, `operationId`, `attachmentOperationId`
(`null` for an attachment), `authorizationScope`, `authorizationId`,
`authorizationRevision`, `logicalOperationId`, `requestBinding` and `expected`.

Results are `attached_incomplete` or `configure_acknowledged` with the `receipt`,
`refused` with the `refusal`, `conflict`, `timeout`, `unknown`, or `not_replayed`.
All but `conflict` and `not_replayed` say in `replayed` whether this call sent the
replay. `not_replayed` means this call sent no write, and says nothing about the original request:

| `reason`                                               | Replay still available?                                       |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| `test_mode_key_required`, `not_authorized`             | Yes                                                           |
| `replay_not_open_yet`                                  | Yes, from `opensAtMs`                                         |
| `provider_read_failed`, `provider_state_changed`       | Yes, once Stripe answers and matches the approved terms again |
| `operation_not_found`, `unsupported_execution_profile` | No                                                            |
| `never_dispatched`, `outcome_already_retained`         | Not needed. Read the retained status.                         |
| `replay_window_closed`, `replay_already_used`          | No                                                            |
| `replay_claim_unconfirmed`, `replay_deadline_exceeded` | Read `replay.used`. The claim may have been recorded.         |

Only 400 and 402 answers of type `StripeInvalidRequestError` or `StripeCardError`
become `refused`. Authentication, rate limit, conflict and server errors do not prove
that nothing was written, so they stay unknown. See
[After a restart](./renewal-price-replacement.md#after-a-restart) for when to use it.

### Observe a renewal price replacement

`BetterStripe` from `@fantastic.dev/better-stripe/node` exposes
`observeRenewalPriceReplacement(ctx, options)`. Call it from a Convex Node action
to read what Stripe currently confirms about one replacement. It only sends GET
requests, never retries them, and works from any action or SDK instance at any time
after the attachment operation is stored.

```ts
const observed = await betterStripe.observeRenewalPriceReplacement(ctx, {
  attachmentOperationId,
  configurationOperationId, // As soon as a configuration operation exists.
  componentScope: "primary", // Your stable name for this component installation.
  observationQuery: internal.renewalAuthorization.observe,
  invoiceQuery: internal.renewalAuthorization.invoices,
});
if (observed.status === "effective") {
  // Apply your own membership policy. The SDK has changed nothing.
}
```

| `status`              | What Stripe confirmed                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none`                | No attachment receipt is retained, and the original subscription is active, has no schedule and still bills the original item, price and paid period.                                       |
| `attached_incomplete` | The acknowledged schedule still has only the current paid phase. No target price is configured.                                                                                             |
| `pending`             | The original price is still current, and the acknowledged target phase starts at the paid period end.                                                                                       |
| `effective`           | The target phase is current, one subscription item bills the target price for exactly that period, every retained setting matches, and the renewal invoice belongs to that item and period. |
| `unknown`             | Stripe's data does not prove one of the states above. See `reason`.                                                                                                                         |
| `conflict`            | Stripe's data contradicts the retained operation, for example a changed setting, phase or customer.                                                                                         |
| `refused`             | Your host or the supported profile did not allow the read.                                                                                                                                  |

The first four states include `originalPriceId`, `targetPriceId`,
`effectivePeriodBoundary` (Unix seconds, the paid period end where the target price
starts), `subscriptionId`, `scheduleId` and `observedAt`. `effective` adds
`observedItemId` and `nativePeriod`; Stripe can give the renewed item a new ID.

The clock never selects a state. After the boundary passes, the result stays
`pending` while Stripe still reports the original phase and item. `effective`
does not mean the invoice is paid, and the read never changes membership, access or
entitlements in your app.

`none` is not permission to attach again. If an attachment ended in `unknown` or
`timeout`, keep that operation and investigate it. A schedule without a retained
receipt returns `unknown` with `unacknowledged_schedule` and is never adopted.

#### Unknown, conflict and refused

`unknown` and `conflict` carry a `reason`, the raw `scheduleStatus` when it was
read, and safe `diagnostics` for a failed Stripe request. Common `unknown` reasons:

- `provider_read_failed`: a Stripe request failed. Observe again later.
- `schedule_canceled`, `schedule_released`, `schedule_completed`: the schedule has
  ended. Its status alone does not prove which price took effect.
- `subscription_not_active`, `original_period_changed`: without an attachment
  receipt, the subscription is not `active` or has left the original paid period.
- `renewal_invoice_not_correlated`: the target price is current, but its renewal
  invoice is not proven yet.
- `terminal_completion_unproven`, `incomplete_material`: a required fact is missing
  or outside the supported profile. A lost configure response also ends here while
  the replacement is pending, because Stripe's calculated target end was never
  acknowledged.
- `observation_deadline_exceeded`: the read exceeded its 30-second limit.
- `observation_unavailable`: the read could not be completed. Check the stored
  operations and your host queries.

`refused` reasons are `test_mode_key_required`, `not_authorized`,
`authorization_changed`, `authorization_scope_mismatch`, `operation_not_found` and
`unsupported_execution_profile`.

Always pass `configurationOperationId` once that operation exists. Without it, an
already configured schedule is reported as `unknown` or `conflict`, not `pending`.

#### Authorize each read

The action needs an authenticated identity. The SDK calls your query before the
first Stripe request and again between requests. The query receives
`componentScope`, `parentOperationId` (the attachment operation) and `operationId`
(the configuration operation, or `null`). Authenticate with `ctx.auth`, check your
own policy, and return `null` to refuse, or the same three fields plus:

- `tokenIdentifier` of the calling identity;
- `authorizationId`, a positive integer `authorizationRevision`, and `expiresAtMs`
  from your stored permission record. All values must stay the same during one read,
  so do not calculate a sliding expiry;
- `providerScope`: `mode: "platform"`, `stripeAccount: null`, `livemode`,
  `customerAccountId`, `subscriptionId` and `scheduleId`. Use `null` for
  `scheduleId` only while no attachment receipt is retained.

A scope for another customer, subscription or schedule is refused before any Stripe
request. A revision that changes during the read is refused before the next one.
`invoiceQuery` is a separate permission, asked only when a renewal invoice must be
read. Its arguments add `capability`, `originalInvoiceId`, `currentInvoiceId` and a
`providerScope` with `customerId`; return them with the same grant fields.

#### Retain and read back an effective observation

Pass `retainWitness: { witnessId, retentionQuery }` to store the complete evidence
when, and only when, the result is `effective`. The result then has a `witness`
with status `retained`, `not_retained` or `conflict`. Retention also needs a
configuration operation that was attempted. Save the retained `scope`,
`witnessRowId` and `payloadBinding` in your app; your read query returns them later.

```ts
const past = await betterStripe.readRenewalWitness(ctx, {
  attachmentOperationId,
  configurationOperationId,
  componentScope: "primary",
  witnessId,
  observationQuery: internal.renewalAuthorization.observe,
  witnessQuery: internal.renewalAuthorization.readWitness,
});
```

This makes no Stripe request. `retained` returns the stored identities, period and
original `observedAt` with `observedStatus: "effective"`. It describes that past
moment, not the current subscription, and still reads back after the subscription
changes or ends. Retention and reading are separate permissions: their queries
receive `{ capability, scope }` and `{ capability, identity }`, and return the grant
fields with that scope. The read grant also returns `witnessRowId` and
`payloadBinding`. The [example host queries](./renewal-example-authorization.md)
show all four permissions.

#### Supported profile

Observation covers the replacements that attachment and configuration support:
platform test mode, API version `2026-09-30.endive`, classic billing, an unchanged
cadence, no discounts and month or year anchors on day 1 to 28. For `pending`, and
for `effective` once a configure response is retained, the boundary must be on the
billing anchor's cycle and the acknowledged target end exactly one billing period
later in UTC. Otherwise the result is `unknown`. Reads are sequential, so another writer can change Stripe between them.
