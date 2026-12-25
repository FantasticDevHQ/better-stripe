/**
 * Offers one renewal price change and prints a signed-in link to it.
 *
 *   pnpm run renewal:offer --subscription sub_… --price price_… --product prod_…
 *
 * The key pair lives only in this process: the deployment receives the public
 * key, and the link carries a 12-hour token. Running it again signs out earlier
 * links. For local and test-mode deployments only.
 */
import { parseArgs } from "node:util";
import { convexEnvSet, convexRun } from "./convex-cli.js";
import { createSignIn } from "./renewal-sign-in.js";

const { values } = parseArgs({
  options: {
    subscription: { type: "string" },
    price: { type: "string" },
    product: { type: "string" },
    site: { type: "string", default: process.env.VITE_CONVEX_SITE_URL },
    app: { type: "string", default: "http://localhost:5173" },
  },
});
const { subscription, price, product, site, app } = values;
if (!subscription || !price || !product || !site) {
  console.error(
    "Usage: pnpm run renewal:offer --subscription sub_… --price price_… --product prod_… --site https://<deployment>.convex.site",
  );
  process.exit(1);
}
const signIn = createSignIn(site);
convexEnvSet("RENEWAL_EXAMPLE_JWKS", signIn.jwks);
const customer = signIn.customer("renewal-customer");
convexRun("renewalChange/mutations:offer", {
  tokenIdentifier: customer.tokenIdentifier,
  subscriptionId: subscription,
  targetPriceId: price,
  targetProductId: product,
});
console.log(`${app}/demo/renewal#token=${customer.token}`);
