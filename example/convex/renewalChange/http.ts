import type { httpRouter } from "convex/server";
import { env, httpAction } from "../_generated/server";

/** Public verification keys only. Without a configured key nobody can sign in. */
export function registerRenewalSignIn(http: ReturnType<typeof httpRouter>) {
  http.route({
    path: "/renewal-example/jwks.json",
    method: "GET",
    handler: httpAction(
      async () =>
        new Response(env.RENEWAL_EXAMPLE_JWKS ?? '{"keys":[]}', {
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
          },
        }),
    ),
  });
}
