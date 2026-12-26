import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  createScenario,
  runOriginal,
  runReplay,
  scenarioNames,
  stageWrites,
} from "./renewal-replay-scenarios.mjs";

// Real Stripe sandbox answers, recorded by renewal-replay-sandbox.test.mjs.
const recording = JSON.parse(
  readFileSync(
    new URL("./fixtures/renewal-replay-recording.json", import.meta.url),
    "utf8",
  ),
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("holds one recording of every prior attempt", () => {
  expect(
    recording.scenarios.map(({ stage, attempt }) => `${stage}-${attempt}`),
  ).toEqual(scenarioNames);
});

it.each(recording.scenarios)(
  "$stage, original $attempt: matches the recorded Stripe exchange",
  { timeout: 30_000 },
  async ({ stage, attempt, approval, expected, clock, exchanges }) => {
    let phase = "original";
    const pending = [...exchanges];
    const sent = [];
    vi.spyOn(Date, "now").mockImplementation(() => clock[phase]);
    vi.stubGlobal("fetch", async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const request = {
        phase,
        method: init?.method ?? "GET",
        path: url.pathname + url.search,
        key: headers.get("idempotency-key"),
        version: headers.get("stripe-version"),
        body: init?.body ? String(init.body) : null,
      };
      // Each recorded answer serves exactly the request it was recorded for.
      const index = pending.findIndex((row) =>
        Object.entries(request).every(([name, value]) => row[name] === value),
      );
      if (index < 0)
        throw Error(`Not recorded: ${request.method} ${request.path}`);
      const [row] = pending.splice(index, 1);
      sent.push(row);
      if (row.lost) throw new TypeError(`Recorded loss of the ${row.lost}`);
      return new Response(JSON.stringify(row.response), {
        status: row.status,
        headers: {
          "content-type": "application/json",
          "request-id": row.requestId,
        },
      });
    });
    const scenario = createScenario({
      stage,
      expected,
      approval,
      apiKey: "sk_test_recorded_replay",
    });
    await runOriginal(scenario, stage, attempt);
    phase = "replay";
    await runReplay(scenario, stage, attempt, () =>
      stageWrites({ stage, exchanges: sent }),
    );
    expect(pending).toEqual([]);
  },
);
