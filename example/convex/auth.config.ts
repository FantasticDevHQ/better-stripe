import type { AuthConfig } from "convex/server";

/**
 * Accounts for the renewal example only. The persona switcher stays an
 * unauthenticated demo. A developer creates a key pair and a signed-in link with
 * `pnpm run renewal:offer`; this deployment holds only the public key.
 */
// Convex sets this itself, and auth.config.ts cannot read the typed `env`.
// eslint-disable-next-line @convex-dev/no-process-env
const site = process.env.CONVEX_SITE_URL;

export default {
  providers: [
    {
      type: "customJwt",
      applicationID: "better-stripe-renewal-example",
      issuer: `${site}/renewal-example`,
      jwks: `${site}/renewal-example/jwks.json`,
      algorithm: "ES256",
    },
  ],
} satisfies AuthConfig;
