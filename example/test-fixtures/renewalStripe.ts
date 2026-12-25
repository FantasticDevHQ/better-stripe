/**
 * A small in-memory Stripe for the renewal example. It answers only the requests
 * the public renewal methods send, and builds the replacement phase from the
 * actual configure request. Synthetic data; it proves nothing about real Stripe.
 *
 * `serveRenewalStripe` serves it to the backend tests and the browser E2E.
 */
type Data = Record<string, unknown>;
export type RenewalReply = { status: number; body: unknown } | "lost";
export type RenewalFault = "lose_attach_response" | "lose_configure_response";

/** Midnight UTC on the first of the month, `offset` months from `now`. */
function monthStart(now: number, offset: number) {
  const date = new Date(now * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1) / 1000;
}
function price(id: string, product: string, amount: number, nickname: string) {
  return {
    id,
    object: "price",
    active: true,
    billing_scheme: "per_unit",
    created: 1_700_000_000,
    currency: "usd",
    livemode: false,
    metadata: {},
    nickname,
    product,
    recurring: {
      interval: "month",
      interval_count: 1,
      meter: null,
      trial_period_days: null,
      usage_type: "licensed",
    },
    tiers_mode: null,
    transform_quantity: null,
    type: "recurring",
    unit_amount: amount,
    unit_amount_decimal: String(amount),
  };
}
type Price = ReturnType<typeof price>;
function plan(source: Price) {
  return {
    id: source.id,
    object: "plan",
    active: source.active,
    amount: source.unit_amount,
    amount_decimal: source.unit_amount_decimal,
    billing_scheme: "per_unit",
    created: source.created,
    currency: source.currency,
    interval: source.recurring.interval,
    interval_count: 1,
    livemode: false,
    metadata: source.metadata,
    meter: null,
    nickname: source.nickname,
    product: source.product,
    tiers_mode: null,
    transform_usage: null,
    trial_period_days: null,
    usage_type: "licensed",
  };
}
const selfIssuer = { type: "self" };

function subscriber(name: string, now: number) {
  const ids = {
    subscription: `sub_${name}`,
    account: `acct_${name}`,
    customer: `cus_${name}`,
    schedule: `sub_sched_${name}`,
    originalInvoice: `in_${name}_original`,
    renewalInvoice: `in_${name}_renewal`,
  };
  const start = monthStart(now, 0);
  const boundary = monthStart(now, 1);
  const original = price(
    `price_${name}_starter`,
    `prod_${name}_starter`,
    1000,
    "Starter",
  );
  const target = price(`price_${name}_pro`, `prod_${name}_pro`, 2500, "Pro");
  const subscription = {
    id: ids.subscription,
    object: "subscription",
    application_fee_percent: null,
    automatic_tax: { disabled_reason: null, enabled: false, liability: null },
    billing_cycle_anchor: start,
    billing_cycle_anchor_config: null,
    billing_mode: { type: "classic", flexible: null },
    billing_schedules: [],
    billing_thresholds: null,
    cancel_at: null,
    cancel_at_period_end: false,
    canceled_at: null,
    collection_method: "charge_automatically",
    currency: "usd",
    customer: ids.customer,
    customer_account: ids.account,
    days_until_due: null,
    default_payment_method: null,
    default_source: null,
    default_tax_rates: [],
    description: null as string | null,
    discounts: [],
    ended_at: null,
    invoice_settings: {
      account_tax_ids: null,
      custom_fields: null,
      description: null,
      footer: null,
      issuer: selfIssuer,
    },
    items: {
      object: "list",
      has_more: false,
      data: [
        {
          id: `si_${name}_original`,
          object: "subscription_item",
          billing_thresholds: null,
          current_period_start: start,
          current_period_end: boundary,
          current_trial: null,
          discounts: [],
          metadata: {},
          price: original,
          plan: plan(original),
          quantity: 1,
          subscription: ids.subscription,
          tax_rates: [],
        },
      ],
    },
    latest_invoice: ids.originalInvoice,
    livemode: false,
    managed_payments: null,
    metadata: {},
    next_pending_invoice_item_invoice: null,
    on_behalf_of: null,
    pause_collection: null,
    payment_settings: {
      payment_method_options: null,
      payment_method_types: null,
      save_default_payment_method: "off",
    },
    pending_invoice_item_interval: null,
    pending_setup_intent: null,
    pending_update: null,
    schedule: null as string | null,
    status: "active",
    transfer_data: null,
    trial_end: null,
    trial_settings: null,
    trial_start: null,
  };
  return {
    name,
    ids,
    start,
    boundary,
    targetEnd: monthStart(now, 2),
    prices: { original, target } as Record<string, Price>,
    subscription,
    paidSubscription: structuredClone(subscription),
    customer: {
      id: ids.customer,
      object: "customer",
      customer_account: ids.account,
      discount: null,
      livemode: false,
    },
    schedule: null as null | (Data & { phases: Data[] }),
    fault: null as RenewalFault | null,
    writes: [] as string[],
  };
}
export type RenewalSubscriber = ReturnType<typeof subscriber>;

function newSchedule(owner: RenewalSubscriber, created: number) {
  const period = { start_date: owner.start, end_date: owner.boundary };
  return {
    id: owner.ids.schedule,
    object: "subscription_schedule",
    application: null,
    billing_mode: { type: "classic", flexible: null },
    canceled_at: null,
    completed_at: null,
    created,
    current_phase: { ...period },
    customer: owner.ids.customer,
    customer_account: owner.ids.account,
    default_settings: {
      application_fee_percent: null,
      automatic_tax: { disabled_reason: null, enabled: false, liability: null },
      billing_cycle_anchor: "automatic",
      billing_thresholds: null,
      collection_method: "charge_automatically",
      default_payment_method: null,
      description: null,
      invoice_settings: {
        account_tax_ids: null,
        custom_fields: null,
        days_until_due: null,
        description: null,
        footer: null,
        issuer: selfIssuer,
      },
      on_behalf_of: null,
      transfer_data: null,
    },
    end_behavior: "release",
    livemode: false,
    metadata: {},
    pause_schedules: [],
    phases: [
      {
        ...period,
        add_invoice_items: [],
        application_fee_percent: null,
        billing_cycle_anchor: null,
        billing_thresholds: null,
        collection_method: null,
        currency: "usd",
        default_payment_method: null,
        default_tax_rates: [],
        description: null,
        discounts: [],
        invoice_settings: null,
        items: [
          {
            billing_thresholds: null,
            discounts: [],
            metadata: {},
            plan: owner.prices.original.id,
            price: owner.prices.original.id,
            quantity: 1,
            tax_rates: [],
          },
        ],
        metadata: {},
        on_behalf_of: null,
        proration_behavior: "create_prorations",
        transfer_data: null,
        trial: false,
        trial_end: null,
      },
    ],
    released_at: null,
    released_subscription: null,
    status: "active",
    subscription: owner.ids.subscription,
    test_clock: null,
  };
}

function invoice(id: string, owner: RenewalSubscriber) {
  return {
    id,
    object: "invoice",
    billing_reason: "subscription_cycle",
    currency: "usd",
    customer: owner.ids.customer,
    customer_account: owner.ids.account,
    livemode: false,
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: owner.ids.subscription },
    },
    status: "open",
  };
}
function invoiceLines(id: string, billed: RenewalSubscriber["subscription"]) {
  const item = billed.items.data[0];
  return {
    object: "list",
    has_more: false,
    url: `/v1/invoices/${id}/lines`,
    data: [
      {
        id: id.replace("in_", "il_"),
        object: "line_item",
        currency: "usd",
        invoice: id,
        livemode: false,
        parent: {
          type: "subscription_item_details",
          invoice_item_details: null,
          subscription_item_details: {
            proration: false,
            subscription: billed.id,
            subscription_item: item.id,
          },
        },
        period: {
          start: item.current_period_start,
          end: item.current_period_end,
        },
        pricing: {
          type: "price_details",
          price_details: { price: item.price.id, product: item.price.product },
          unit_amount_decimal: item.price.unit_amount_decimal,
        },
        quantity: item.quantity,
        quantity_decimal: String(item.quantity),
      },
    ],
  };
}

export function createRenewalStripe(now = () => Math.floor(Date.now() / 1000)) {
  const subscribers = new Map<string, RenewalSubscriber>();
  const find = (match: (owner: RenewalSubscriber) => boolean) =>
    [...subscribers.values()].find(match);
  const ok = (body: unknown): RenewalReply => ({ status: 200, body });
  const failed = (status: number, message: string): RenewalReply => ({
    status,
    body: { error: { type: "invalid_request_error", message } },
  });

  function write(path: string, form: URLSearchParams): RenewalReply {
    if (path === "/v1/subscription_schedules") {
      const owner = find(
        ({ ids }) => ids.subscription === form.get("from_subscription"),
      );
      if (!owner) return failed(404, "No such subscription");
      owner.writes.push(path);
      if (owner.schedule) return failed(400, "Already has a schedule");
      owner.schedule = newSchedule(owner, now());
      owner.subscription.schedule = owner.ids.schedule;
      return owner.fault === "lose_attach_response"
        ? "lost"
        : ok(owner.schedule);
    }
    const owner = find(
      ({ ids }) => path === `/v1/subscription_schedules/${ids.schedule}`,
    );
    if (!owner?.schedule) return failed(404, `Unexpected write: ${path}`);
    owner.writes.push(path);
    const target = Object.values(owner.prices).find(
      ({ id }) => id === form.get("phases[1][items][0][price]"),
    );
    if (
      !target ||
      form.get("phases[0][items][0][price]") !== owner.prices.original.id ||
      form.get("phases[1][start_date]") !== String(owner.boundary)
    )
      return failed(400, "Unexpected phases");
    const [current] = owner.schedule.phases;
    const [item] = current.items as Data[];
    owner.schedule.phases = [
      current,
      {
        ...structuredClone(current),
        start_date: owner.boundary,
        end_date: owner.targetEnd,
        billing_cycle_anchor: "automatic",
        proration_behavior: "none",
        items: [{ ...item, price: target.id, plan: target.id }],
      },
    ];
    return owner.fault === "lose_configure_response"
      ? "lost"
      : ok(owner.schedule);
  }

  function read(path: string): RenewalReply {
    for (const owner of subscribers.values()) {
      const { ids } = owner;
      const bodies: Record<string, unknown> = {
        [`/v1/subscriptions/${ids.subscription}`]: owner.subscription,
        [`/v1/customers/${ids.customer}`]: owner.customer,
        [`/v1/subscription_schedules/${ids.schedule}`]: owner.schedule,
        [`/v1/invoices/${ids.originalInvoice}`]: invoice(
          ids.originalInvoice,
          owner,
        ),
        [`/v1/invoices/${ids.originalInvoice}/lines`]: invoiceLines(
          ids.originalInvoice,
          owner.paidSubscription,
        ),
        [`/v1/invoices/${ids.renewalInvoice}`]: invoice(
          ids.renewalInvoice,
          owner,
        ),
        [`/v1/invoices/${ids.renewalInvoice}/lines`]: invoiceLines(
          ids.renewalInvoice,
          owner.subscription,
        ),
      };
      for (const entry of Object.values(owner.prices))
        bodies[`/v1/prices/${entry.id}`] = entry;
      if (bodies[path]) return ok(bodies[path]);
    }
    return failed(404, `Unexpected read: ${path}`);
  }

  return {
    add(name: string) {
      const owner = subscriber(name, now());
      if (owner.boundary - now() < 60)
        throw new Error("Too close to the end of the month for this fixture");
      subscribers.set(name, owner);
      return owner;
    },
    get(name: string) {
      const owner = subscribers.get(name);
      if (!owner) throw new Error(`Unknown subscriber: ${name}`);
      return owner;
    },
    /** The seller moves the subscription to the other price before scheduling. */
    reprice(name: string) {
      const owner = this.get(name);
      const [item] = owner.subscription.items.data;
      item.price = owner.prices.target;
      item.plan = plan(owner.prices.target);
    },
    /** What Stripe does at the boundary: the target phase starts and invoices. */
    renew(name: string) {
      const owner = this.get(name);
      const next = owner.schedule?.phases[1];
      const target = Object.values(owner.prices).find(
        ({ id }) => id === (next?.items as Data[] | undefined)?.[0].price,
      );
      if (!owner.schedule || !next || !target)
        throw new Error("No replacement phase to renew into");
      owner.schedule.current_phase = {
        start_date: next.start_date,
        end_date: next.end_date,
      };
      Object.assign(owner.subscription.items.data[0], {
        id: `si_${name}_renewed`,
        price: target,
        plan: plan(target),
        current_period_start: owner.boundary,
        current_period_end: owner.targetEnd,
      });
      owner.subscription.latest_invoice = owner.ids.renewalInvoice;
    },
    handle(method: string, path: string, body = ""): RenewalReply {
      const reply =
        method === "POST" ? write(path, new URLSearchParams(body)) : read(path);
      return reply === "lost" ? reply : structuredClone(reply);
    },
  };
}
export type RenewalStripe = ReturnType<typeof createRenewalStripe>;
