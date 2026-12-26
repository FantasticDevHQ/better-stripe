import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("imports the renewal methods from the packed /node entry with a typed app context", () => {
  const directory = mkdtempSync(
    resolve(tmpdir(), "better-stripe-renewal-consumer-"),
  );
  try {
    execFileSync("pnpm", ["pack", "--pack-destination", directory], {
      stdio: "pipe",
    });
    const archive = readdirSync(directory).find((name) =>
      name.endsWith(".tgz"),
    );
    if (!archive) throw new Error("Package archive missing");
    execFileSync("tar", ["-xzf", resolve(directory, archive), "-C", directory]);
    const consumer = resolve(directory, "package");
    symlinkSync(
      resolve("node_modules"),
      resolve(consumer, "node_modules"),
      "dir",
    );
    copyFileSync(
      resolve("scripts/fixtures/renewal-consumer.ts"),
      resolve(consumer, "consumer.ts"),
    );
    execFileSync(
      resolve("node_modules/.bin/tsc"),
      [
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--target",
        "ES2022",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "consumer.ts",
      ],
      { cwd: consumer, stdio: "pipe", encoding: "utf8" },
    );
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `const node = await import("@fantastic.dev/better-stripe/node");
        const methods = ["readRenewalPriceReplacementContext", "attachRenewalSchedule", "configureRenewalSchedule", "replayRenewalOperation", "observeRenewalPriceReplacement", "readRenewalWitness"];
        console.log(JSON.stringify({
          from: import.meta.resolve("@fantastic.dev/better-stripe/node"),
          types: [
            ...methods.map((name) => typeof node.BetterStripe.prototype[name]),
            typeof node.prepareRenewalAttachmentOperation,
            typeof node.prepareRenewalConfigurationOperation,
          ],
        }));`,
      ],
      { cwd: consumer, encoding: "utf8" },
    );
    const { from, types } = JSON.parse(output);
    expect(from).toContain("better-stripe-renewal-consumer-");
    expect(types).toEqual(Array(8).fill("function"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
