/**
 * Sends every request for api.stripe.com to a local fake instead. The SDK uses
 * `fetch` for single-attempt calls and `node:https` for the rest, so both are
 * covered; the SDK and the example run unchanged.
 *
 * The E2E run loads this file into the local Convex backend's Node processes with
 * `NODE_OPTIONS=--import`. The backend tests call `redirectStripe` directly.
 */
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";

const STRIPE_HOST = "api.stripe.com";

/** @param {string} target @returns {() => void} Restores both transports. */
export function redirectStripe(target) {
  const { hostname, port } = new URL(target);
  const originalFetch = globalThis.fetch;
  const originalRequest = https.request;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === STRIPE_HOST
      ? originalFetch(new URL(url.pathname + url.search, target), init)
      : originalFetch(input, init);
  };
  https.request = (options, ...rest) => {
    if (options?.host !== STRIPE_HOST) return originalRequest(options, ...rest);
    const { path, method, headers } = options;
    const request = http.request({
      host: hostname,
      port,
      path,
      method,
      headers,
      agent: false,
    });
    // Stripe's client writes the request once TLS is ready.
    request.once("socket", (socket) =>
      socket.once("connect", () => socket.emit("secureConnect")),
    );
    return request;
  };
  syncBuiltinESMExports();
  return () => {
    globalThis.fetch = originalFetch;
    https.request = originalRequest;
    syncBuiltinESMExports();
  };
}

if (process.env.E2E_STRIPE_URL) redirectStripe(process.env.E2E_STRIPE_URL);
