/**
 * Runs the renewal E2E against this worktree's real local Convex backend. Only
 * api.stripe.com is replaced, by a local fake. Run `pnpm worktree:setup` first.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serveRenewalStripe } from "../test-fixtures/serveRenewalStripe";

const root = resolve(import.meta.dirname, "../..");
const redirect = resolve(
  import.meta.dirname,
  "../test-fixtures/redirectStripe.mjs",
);
const { ports } = JSON.parse(
  readFileSync(resolve(root, ".worktree/local.json"), "utf8"),
) as { ports: { web: number; cloud: number; site: number } };

async function pnpm(args: string[], cwd: string, env = {}) {
  const child = spawn("pnpm", args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  const [code] = await once(child, "exit");
  return code as number | null;
}

const { url, close } = await serveRenewalStripe();
let code: number | null;
try {
  // The redirect must be in place before the backend starts its Node workers.
  code = await pnpm(["worktree:start"], root, {
    E2E_STRIPE_URL: url,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(redirect)}`,
  });
  if (code === 0)
    code = await pnpm(
      ["exec", "playwright", "test", "e2e/customer/renewal-change.spec.ts"],
      resolve(root, "example"),
      {
        E2E_STRIPE_URL: url,
        E2E_PORT: String(ports.web),
        VITE_CONVEX_URL: `http://127.0.0.1:${ports.cloud}`,
        VITE_CONVEX_SITE_URL: `http://127.0.0.1:${ports.site}`,
        CONVEX_AGENT_MODE: "anonymous",
        CONVEX_ENV_FILE: resolve(root, ".worktree/convex.env"),
      },
    );
} finally {
  await pnpm(["worktree:stop"], root);
  await close();
}
process.exit(code ?? 1);
