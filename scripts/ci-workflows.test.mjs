import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readWorkflow = (name) =>
  readFileSync(
    new URL(`../.github/workflows/${name}`, import.meta.url),
    "utf8",
  );

const CACHE_ACTION = "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const DRAFT_GUARD =
  "github.event_name != 'pull_request' || !github.event.pull_request.draft";

describe("CI workflow guardrails (BTS-394)", () => {
  it("skips draft PRs on ci.yml and combines always() cleanly on aggregators", () => {
    const ci = readWorkflow("ci.yml");

    expect(ci).toMatch(
      /pull_request:\n\s+branches: \[main\]\n\s+types: \[opened, synchronize, reopened, ready_for_review\]/,
    );

    const jobMatches = [
      ...ci.matchAll(/^ {2}([a-z0-9_-]+):\n((?: {4}.*\n|\n)*)/gm),
    ];
    const jobs = new Map(jobMatches.map((m) => [m[1], m[2]]));

    for (const name of [
      "static",
      "test",
      "coverage",
      "shadscan",
      "codegen",
      "focused",
    ]) {
      expect(jobs.get(name), `job ${name} must guard draft PRs`).toContain(
        `if: ${DRAFT_GUARD}`,
      );
    }

    for (const aggregator of ["ci", "quality"]) {
      expect(
        jobs.get(aggregator),
        `aggregator ${aggregator} must combine always() with draft PR guard`,
      ).toContain(`if: always() && (${DRAFT_GUARD})`);
    }
  });

  it("uses SHA-pinned actions/cache for Turborepo and Convex in ci.yml", () => {
    const ci = readWorkflow("ci.yml");

    expect(ci).toContain(`uses: ${CACHE_ACTION}`);
    expect(ci).toContain("path: .turbo");
    expect(ci).toContain(
      "key: ${{ runner.os }}-turbo-${{ github.job }}-${{ github.sha }}",
    );
    expect(ci).toContain("path: ~/.cache/convex");
    expect(ci).toContain(
      "key: ${{ runner.os }}-convex-${{ hashFiles('pnpm-lock.yaml') }}",
    );
  });

  it("keeps public OSS ubuntu-24.04 runners and 8 test shards in ci.yml", () => {
    const ci = readWorkflow("ci.yml");

    expect(ci).not.toContain("ubicloud-");
    expect(ci).toContain("shard: [1, 2, 3, 4, 5, 6, 7, 8]");
    expect(ci).toContain("--shard=${{ matrix.shard }}/8");
  });

  it("guards draft PRs, scopes via git diff, and caches Convex in worktree.yml", () => {
    const worktree = readWorkflow("worktree.yml");

    expect(worktree).toContain(
      "types: [opened, synchronize, reopened, ready_for_review]",
    );
    expect(worktree).toContain(`if: ${DRAFT_GUARD}`);
    expect(worktree).toContain("id: scope");
    expect(worktree).toContain(
      'diff --name-only --no-renames "$BASE_SHA...$HEAD_SHA"',
    );
    expect(worktree).toContain(`uses: ${CACHE_ACTION}`);
    expect(worktree).toContain("path: ~/.cache/convex");
    expect(worktree).toContain(
      "key: ${{ runner.os }}-convex-${{ hashFiles('pnpm-lock.yaml') }}",
    );
    expect(worktree).not.toContain("ubicloud-");
  });

  it("starts worktree.yml on every PR so its required check always reports", () => {
    const worktree = readWorkflow("worktree.yml");
    const triggers = worktree.slice(
      worktree.indexOf("\non:"),
      worktree.indexOf("\npermissions:"),
    );

    expect(triggers).toContain("pull_request:");
    expect(triggers).not.toMatch(/^\s+paths(-ignore)?:/m);
    expect(worktree).toContain("name: Real app backend isolation");
  });

  it("avoids blocked pull_request_target while preserving trusted-base checkout in pr-standard workflows", () => {
    const prStandard = readWorkflow("pr-standard.yml");
    const prStandardRerun = readWorkflow("pr-standard-rerun.yml");

    expect(prStandard).not.toContain("pull_request_target");
    expect(prStandard).toContain("pull_request:");
    expect(prStandard).toContain(
      "ref: refs/heads/${{ github.event.repository.default_branch }}",
    );
    expect(prStandard).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );

    expect(prStandardRerun).not.toContain("pull_request_target");
    expect(prStandardRerun).toContain("pull_request:");
    expect(prStandardRerun).toContain("repository: FantasticDevHQ/.github");
    expect(prStandardRerun).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
  });
});
