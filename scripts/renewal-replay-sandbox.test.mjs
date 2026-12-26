import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import Stripe from "stripe";
import { expect, it } from "vitest";
import {
  ATTEMPTS,
  createScenario,
  runOriginal,
  runReplay,
  STAGES,
  stageWrites,
} from "./renewal-replay-scenarios.mjs";
import { sanitizeRecording } from "./renewal-replay-recording.mjs";

// Opt-in only: records scripts/fixtures/renewal-replay-recording.json from a real
// Stripe sandbox. Never run with a live key.
const key = process.env.BTS_RENEWAL_SANDBOX_KEY;
const output = new URL(
  "./fixtures/renewal-replay-recording.json",
  import.meta.url,
);

it.skipIf(!key)(
  "records one replay of every prior attempt against a real Stripe sandbox",
  async () => {
    if (!/^[rs]k_test_/.test(key)) throw Error("A Stripe test key is required");
    const stripe = new Stripe(key, {
      apiVersion: "2026-09-30.endive",
      maxNetworkRetries: 0,
    });
    const runId = randomUUID();
    const metadata = { qualification: runId };
    const owned = { products: [], prices: [], subscriptions: [], buyer: null };
    const originalFetch = globalThis.fetch;
    const rows = [];
    let active = null;
    let failure;
    globalThis.fetch = async (input, init) => {
      const row = active;
      if (!row) return originalFetch(input, init);
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const method = init?.method ?? "GET";
      const exchange = {
        phase: row.phase,
        method,
        path: url.pathname + url.search,
        key: headers.get("idempotency-key"),
        version: headers.get("stripe-version"),
        body: init?.body ? String(init.body) : null,
      };
      row.exchanges.push(exchange);
      const target =
        method === "POST" &&
        row.phase === "original" &&
        (url.pathname === "/v1/subscription_schedules") ===
          (row.stage === "attach");
      if (target && row.attempt === "unreceived") {
        exchange.lost = "request";
        throw new TypeError("Connection closed before the request was sent");
      }
      // A competing writer, so that Stripe itself refuses the original request.
      if (target && row.attempt === "refused")
        await (row.stage === "attach"
          ? stripe.subscriptionSchedules.create({
              from_subscription: row.expected.subscriptionId,
            })
          : stripe.subscriptionSchedules.release(url.pathname.split("/")[3]));
      const response = await originalFetch(input, init);
      const text = await response.text();
      exchange.status = response.status;
      exchange.requestId = response.headers.get("request-id");
      exchange.replayedByStripe =
        response.headers.get("idempotent-replayed") === "true";
      exchange.response = JSON.parse(text);
      if (target && row.attempt === "applied") {
        exchange.lost = "response";
        throw new TypeError("Connection closed before the response arrived");
      }
      return new Response(text, {
        status: response.status,
        headers: response.headers,
      });
    };
    try {
      const buyer = await stripe.v2.core.accounts.create({
        display_name: "Renewal replay sandbox fixture",
        contact_email: "renewal-sandbox@example.com",
        configuration: { customer: {} },
        metadata,
      });
      owned.buyer = buyer.id;
      for (const [name, unit_amount] of [
        ["Original", 1000],
        ["Replacement", 1200],
      ]) {
        const product = await stripe.products.create({
          name: `${name} renewal replay fixture`,
          metadata,
        });
        owned.products.push(product.id);
        const price = await stripe.prices.create({
          product: product.id,
          currency: "usd",
          unit_amount,
          recurring: { interval: "month" },
        });
        owned.prices.push(price.id);
      }
      // One customer for all: its later invoices must not block earlier replays.
      for (const stage of STAGES)
        for (const attempt of ATTEMPTS) {
          const subscription = await stripe.subscriptions.create({
            customer_account: buyer.id,
            items: [{ price: owned.prices[0] }],
            billing_mode: { type: "classic" },
            collection_method: "send_invoice",
            days_until_due: 30,
            metadata,
          });
          owned.subscriptions.push(subscription.id);
          await stripe.invoices.pay(subscription.latest_invoice, {
            paid_out_of_band: true,
          });
          const item = subscription.items.data[0];
          const row = {
            stage,
            attempt,
            approval: randomUUID(),
            expected: {
              customerAccountId: buyer.id,
              subscriptionId: subscription.id,
              itemId: item.id,
              currentPriceId: owned.prices[0],
              currentProductId: owned.products[0],
              targetPriceId: owned.prices[1],
              targetProductId: owned.products[1],
              periodStart: item.current_period_start,
              periodEnd: item.current_period_end,
              livemode: false,
            },
            clock: { original: Date.now() },
            exchanges: [],
            phase: "original",
          };
          rows.push(row);
          row.scenario = createScenario({ ...row, apiKey: key });
          active = row;
          const retained = await runOriginal(row.scenario, stage, attempt);
          active = null;
          row.opensAtMs = retained.replay.opensAtMs;
        }
      for (const row of rows) {
        const wait = row.opensAtMs + 1000 - Date.now();
        if (wait > 0) await new Promise((done) => setTimeout(done, wait));
        row.phase = "replay";
        row.clock.replay = Date.now();
        active = row;
        await runReplay(row.scenario, row.stage, row.attempt, () =>
          stageWrites(row),
        );
        active = null;
      }
      writeFileSync(
        output,
        `${JSON.stringify(
          sanitizeRecording({
            provider: "Stripe sandbox",
            apiVersion: "2026-09-30.endive",
            recordedAt: new Date().toISOString(),
            scenarios: rows.map(
              ({ stage, attempt, approval, expected, clock, exchanges }) => ({
                stage,
                attempt,
                approval,
                expected,
                clock,
                exchanges,
              }),
            ),
          }),
          null,
          1,
        )}\n`,
      );
    } catch (error) {
      failure = error;
    }
    active = null;
    globalThis.fetch = originalFetch;
    const left = [];
    const clean = (label, work) => work().catch(() => left.push(label));
    for (const id of owned.subscriptions)
      await clean(id, async () => {
        const { schedule } = await stripe.subscriptions.retrieve(id);
        // The competing writer may have released it already.
        if (schedule)
          await stripe.subscriptionSchedules.release(schedule).catch(() => {});
        await stripe.subscriptions.cancel(id);
      });
    for (const id of owned.prices)
      await clean(id, () => stripe.prices.update(id, { active: false }));
    for (const id of owned.products)
      await clean(id, () => stripe.products.update(id, { active: false }));
    if (owned.buyer)
      await clean(owned.buyer, () =>
        stripe.v2.core.accounts.close(owned.buyer, {
          applied_configurations: ["customer"],
        }),
      );
    if (left.length) console.log(`Not cleaned up: ${left.join(", ")}`);
    console.log(
      JSON.stringify(
        rows.map(({ stage, attempt, exchanges }) => ({
          stage,
          attempt,
          writes: exchanges
            .filter(({ method }) => method === "POST")
            .map(({ phase, status, lost, replayedByStripe }) => ({
              phase,
              status,
              lost,
              replayedByStripe,
            })),
        })),
      ),
    );
    if (failure) throw failure;
    expect(left).toEqual([]);
  },
  400_000,
);
