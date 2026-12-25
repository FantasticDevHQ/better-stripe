import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { createRenewalStripe } from "../../test-fixtures/renewalStripe";

/** The fake Stripe over HTTP, plus `/e2e/*` controls for the browser tests. */
const stripe = createRenewalStripe();
const held = new Map<string, Promise<void>>();
const release = new Map<string, () => void>();

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://stripe.test");
  const body = await text(request);
  const json = (status: number, value: unknown) =>
    response
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(value));
  const [, control, action] = url.pathname.split("/");
  if (control === "e2e") {
    const { name = "", fault = null } = body ? JSON.parse(body) : {};
    if (action === "add") {
      const owner = stripe.add(name);
      owner.fault = fault;
      return json(200, { ids: owner.ids, prices: owner.prices });
    }
    if (action === "hold")
      held.set(name, new Promise((resolve) => release.set(name, resolve)));
    if (action === "release") release.get(name)?.();
    if (action === "renew") stripe.renew(name);
    const owner = action === "health" ? null : stripe.get(name);
    return json(200, { writes: owner?.writes ?? [] });
  }
  const method = request.method ?? "GET";
  const reply = stripe.handle(method, url.pathname, body);
  // Stripe has accepted the write; its response can be held back or lost.
  if (method === "POST")
    for (const [name, gate] of held)
      if (body.includes(stripe.get(name).ids.subscription)) await gate;
  if (reply === "lost") return void request.socket.destroy();
  json(reply.status, reply.body);
}).listen(Number(process.env.E2E_STRIPE_PORT ?? 12111), "127.0.0.1");
