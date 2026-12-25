import type { AuthConfig } from "convex/server";

/**
 * Accounts for the renewal example only. The persona switcher stays an
 * unauthenticated demo. A developer creates a key pair and a signed-in link with
 * `pnpm run renewal:offer`; this deployment holds only the public key.
 */
export default {
  providers: [
    {
      type: "customJwt",
      applicationID: "better-stripe-renewal-example",
      issuer: `${process.env.CONVEX_SITE_URL}/renewal-example`,
      jwks: `${process.env.CONVEX_SITE_URL}/renewal-example/jwks.json`,
      algorithm: "ES256",
    },
  ],
} satisfies AuthConfig;
