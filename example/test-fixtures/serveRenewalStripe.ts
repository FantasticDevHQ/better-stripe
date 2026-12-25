import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { createRenewalStripe } from "./renewalStripe";

/**
 * The fake Stripe on a local port, plus `/e2e/*` controls for browser tests.
 * `onWrite` runs after Stripe accepted a write and before it responds.
 */
export async function serveRenewalStripe({
  port = 0,
  onWrite,
}: { port?: number; onWrite?: () => Promise<unknown> } = {}) {
  const stripe = createRenewalStripe();
  const gates = new Map<string, { wait: Promise<void>; open: () => void }>();
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://stripe.test");
      const method = request.method ?? "GET";
      const body = await text(request);
      const json = (status: number, value: unknown) =>
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(value));
      const [, area, action] = url.pathname.split("/");
      if (area === "e2e") {
        if (action === "health") return json(200, {});
        const { name, fault = null } = JSON.parse(body);
        if (action === "add") stripe.add(name).fault = fault;
        if (action === "renew") stripe.renew(name);
        if (action === "hold") {
          let open = () => {};
          const wait = new Promise<void>((resolve) => (open = resolve));
          gates.set(name, { wait, open });
        }
        if (action === "release") gates.get(name)?.open();
        const { ids, prices, writes } = stripe.get(name);
        return json(200, { ids, prices, writes });
      }
      const reply = stripe.handle(method, url.pathname, body);
      if (method === "POST") {
        await onWrite?.();
        for (const [name, gate] of gates)
          if (body.includes(stripe.get(name).ids.subscription)) await gate.wait;
      }
      if (reply === "lost") return request.socket.destroy();
      return json(reply.status, reply.body);
    })().catch(() => request.socket.destroy());
  });
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve),
  );
  return {
    stripe,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
