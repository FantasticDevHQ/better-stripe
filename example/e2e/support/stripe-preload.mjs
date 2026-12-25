/**
 * Loaded into the local Convex backend's Node processes for the E2E run only
 * (`NODE_OPTIONS=--import`). Requests to Stripe go to the fake server instead;
 * the example, the SDK and the Convex runtime run unchanged.
 */
const target = process.env.E2E_STRIPE_URL;
if (target) {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.origin === "https://api.stripe.com"
      ? original(new URL(url.pathname + url.search, target), init)
      : original(input, init);
  };
}
