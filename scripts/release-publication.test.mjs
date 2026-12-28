import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Manifest } from "release-please";
import { describe, test } from "vitest";
import { validatePullRequest } from "./pr-standard.mjs";
import {
  requirePublication,
  requireRecognizedRelease,
  waitForRegistry,
} from "./release-publication.mjs";
import { footer, releaseBody } from "./release-pr-standard.mjs";

const read = (file) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const workflow = read(".github/workflows/release.yml");
const config = JSON.parse(read("release-please-config.json"));
const runUrl =
  "https://github.com/FantasticDevHQ/better-stripe/actions/runs/123";
const quiet = Object.fromEntries(
  ["error", "warn", "info", "debug", "trace"].map((level) => [level, () => {}]),
);

// Release Please itself, with this repository's config and an in-memory GitHub.
async function releasePlease({ merged = [] } = {}) {
  const each = async function* (items) {
    yield* items;
  };
  const releaseSha = "a".repeat(40);
  const manifest = await Manifest.fromManifest(
    {
      repository: {
        owner: "FantasticDevHQ",
        repo: "better-stripe",
        defaultBranch: "main",
      },
      getFileJson: async (file) =>
        file === "release-please-config.json" ? config : { ".": "0.4.1" },
      getFileContentsOnBranch: async () => ({
        parsedContent: JSON.stringify({
          name: "@fantastic.dev/better-stripe",
          version: "0.4.1",
        }),
      }),
      releaseIterator: () =>
        each([{ tagName: "v0.4.1", name: "v0.4.1", sha: releaseSha }]),
      tagIterator: () => each([]),
      mergeCommitIterator: () =>
        each([
          {
            sha: "b".repeat(40),
            message: "fix(auth): correct session expiry (#7)",
            files: ["src/client/index.ts"],
          },
          { sha: releaseSha, message: "chore: previous release", files: [] },
        ]),
      pullRequestIterator: (_branch, state) =>
        each(state === "MERGED" ? merged : []),
    },
    "main",
    undefined,
    undefined,
    { logger: quiet },
  );
  return manifest;
}

async function candidate() {
  const [pr, ...others] = await (await releasePlease()).buildPullRequests();
  assert.equal(others.length, 0);
  const title = pr.title.toString();
  const generated = pr.body.toString();
  return {
    title,
    generated,
    notes: pr.body.releaseData[0].notes,
    headBranchName: pr.headRefName,
    body: releaseBody({ body: generated, title, runId: "123", runUrl }),
  };
}

async function recognize({ title, body, headBranchName }) {
  const manifest = await releasePlease({
    merged: [
      {
        number: 8,
        title,
        body,
        headBranchName,
        baseBranchName: "main",
        labels: ["autorelease: pending"],
        files: [],
        sha: "c".repeat(40),
      },
    ],
  });
  return await manifest.buildReleases();
}

describe("Release Please with this repository's config", () => {
  test("the tested version is the one the pinned action bundles", () => {
    // Bump these together: 17.13.1 is what release-please-action v5.0.4 ships.
    const pins = [
      ...workflow.matchAll(/googleapis\/release-please-action@(\w+)/g),
    ].map((match) => match[1]);
    assert.deepEqual(
      pins,
      Array(2).fill("27f1e904f8f8f51ba798e71484ab92895a74d0dc"),
    );
    assert.equal(
      JSON.parse(read("package.json")).devDependencies["release-please"],
      "17.13.1",
    );
  });

  test("a generated candidate meets the PR standard and is recognized after merge", async () => {
    const pr = await candidate();
    assert.equal(pr.title, "chore(main): OSS-43 release 0.4.2");
    assert.ok(pr.body.startsWith(`${pr.generated}\n\n`));
    assert.deepEqual(
      validatePullRequest(
        pr,
        ["CHANGELOG.md", "package.json"],
        [{ message: `${pr.title}\n\n${footer}\n` }],
      ),
      [],
    );
    // GitHub can return the body with CRLF line endings.
    for (const body of [pr.body, pr.body.replace(/\n/g, "\r\n")]) {
      const [release, ...others] = await recognize({ ...pr, body });
      assert.equal(others.length, 0);
      assert.equal(release.tag.toString(), "v0.4.2");
      assert.equal(release.sha, "c".repeat(40));
      assert.equal(release.notes, pr.notes);
      assert.match(release.notes, /correct session expiry/);
    }
  });

  test("the policy still rejects the bare generated body", async () => {
    const { title, generated } = await candidate();
    assert.notDeepEqual(validatePullRequest({ title, body: generated }), []);
  });

  test("a retitled release PR can pass the PR standard yet is not recognized", async () => {
    const pr = await candidate();
    const title = "chore(main): BTS-387 release 0.4.2";
    const body = pr.body.replace("Relates to OSS-43", "Relates to BTS-387");
    assert.deepEqual(validatePullRequest({ title, body }), []);
    assert.deepEqual(await recognize({ ...pr, title, body }), []);
    // The workflow turns that silent skip into a failure.
    await assert.rejects(
      requireRecognizedRelease({
        version: "0.4.2",
        releaseCreated: false,
        tagName: "",
        tagExists: async () => false,
      }),
      /did not recognize the merged release PR/,
    );
  });
});

test("a recognized release was tagged now or earlier", async () => {
  const unexpected = async () => assert.fail("no lookup needed");
  await requireRecognizedRelease({
    version: "0.4.2",
    releaseCreated: true,
    tagName: "v0.4.2",
    tagExists: unexpected,
  });
  const looked = [];
  await requireRecognizedRelease({
    version: "0.4.2",
    releaseCreated: false,
    tagName: "",
    tagExists: async (tag) => !!looked.push(tag),
  });
  assert.deepEqual(looked, ["v0.4.2"]);
});

describe("publication outcome", () => {
  const maintenance = {
    version: "0.4.2",
    previousVersion: "0.4.2",
    releaseResult: "success",
    publishResult: "skipped",
    onRegistry: async () => assert.fail("no registry lookup expected"),
  };
  const merged = { ...maintenance, previousVersion: "0.4.1" };

  test("a skipped Publish is reported as no publication on ordinary pushes", async () => {
    assert.match(await requirePublication(maintenance), /^No publication/);
    assert.match(
      await requirePublication({ ...maintenance, previousVersion: undefined }),
      /^No publication/,
    );
  });

  test.each([
    ["release merge", { ...merged, releaseCreated: true, tagName: "v0.4.2" }],
    ["requested tag", { ...maintenance, requestedTag: "v0.4.0" }],
  ])("a %s requires Publish to succeed", async (_name, run) => {
    assert.match(
      await requirePublication({ ...run, publishResult: "success" }),
      /^Published v0\.4\./,
    );
    for (const publishResult of ["skipped", "failure", "cancelled"])
      await assert.rejects(
        requirePublication({ ...run, publishResult }),
        /was not published/,
      );
  });

  test("an unreleased merge passes only when npm has the version", async () => {
    const looked = [];
    const onRegistry = (found) => async (version) => {
      looked.push(version);
      return found;
    };
    assert.match(
      await requirePublication({ ...merged, onRegistry: onRegistry(true) }),
      /already published by another run/,
    );
    await assert.rejects(
      requirePublication({ ...merged, onRegistry: onRegistry(false) }),
      /v0\.4\.2 was not published/,
    );
    assert.deepEqual(looked, ["0.4.2", "0.4.2"]);
    // A failed release job is reported at once, without waiting for npm.
    await assert.rejects(
      requirePublication({ ...merged, releaseResult: "failure" }),
      /was not published/,
    );
  });

  test("a malformed requested tag fails instead of skipping everything", async () => {
    for (const requestedTag of ["0.4.2", "vnext", "v0.4"])
      await assert.rejects(
        requirePublication({ ...maintenance, requestedTag }),
        /not a vX\.Y\.Z release tag/,
      );
  });

  test("the registry wait retries, then gives up", async () => {
    const urls = [];
    const answers = [{ ok: false }, new Error("offline"), { ok: true }];
    const request = async (url) => {
      urls.push(url);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer ?? { ok: false };
    };
    const wait = async () => {};
    assert.equal(await waitForRegistry("0.4.2", { request, wait }), true);
    assert.equal(urls.length, 3);
    assert.equal(
      urls[0],
      "https://registry.npmjs.org/%40fantastic.dev%2Fbetter-stripe/0.4.2",
    );
    assert.equal(
      await waitForRegistry("0.4.2", { attempts: 2, request, wait }),
      false,
    );
    assert.equal(urls.length, 5);
  });
});

describe("release workflow routing", () => {
  const job = (name) => {
    const [, rest] = workflow.split(`\n  ${name}:\n`);
    assert.ok(rest, `missing job ${name}`);
    return rest.split(/\n {2}[\w-]+:\n/)[0];
  };
  // Evaluates the subset of GitHub's expression syntax these conditions use.
  const runs = (name, context) => {
    const source = job(name)
      .match(/^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/m)
      .slice(1)
      .find(Boolean)
      .replace(/needs\.([\w-]+)/g, 'needs["$1"]');
    return new Function(
      "always",
      "cancelled",
      "startsWith",
      "needs",
      "github",
      "inputs",
      `return (${source});`,
    )(
      () => true,
      () => false,
      (text, prefix) => String(text ?? "").startsWith(prefix),
      context.needs,
      context.github,
      { release_tag: "", ...context.inputs },
    );
  };
  const main = { ref: "refs/heads/main", event_name: "push" };
  const dispatch = { ...main, event_name: "workflow_dispatch" };
  const released = (value) => ({
    "release-please": {
      result: "success",
      outputs: { release_created: value },
    },
  });
  const skipped = { "release-please": { result: "skipped", outputs: {} } };

  test.each([
    ["recognized release merge", main, {}, released("true"), true],
    ["ordinary push", main, {}, released(""), false],
    [
      "failed release job",
      main,
      {},
      { "release-please": { result: "failure", outputs: {} } },
      false,
    ],
    [
      "pushed tag",
      { ref: "refs/tags/v0.4.2", event_name: "push" },
      {},
      skipped,
      true,
    ],
    ["manual tag", dispatch, { release_tag: "v0.4.2" }, skipped, true],
    [
      "malformed manual tag",
      dispatch,
      { release_tag: "0.4.2" },
      skipped,
      false,
    ],
  ])("%s", (_name, github, inputs, needs, publishes) => {
    assert.equal(runs("verify-release", { github, inputs, needs }), publishes);
    for (const [result, expected] of [
      [publishes ? "success" : "skipped", publishes],
      ["failure", false],
    ])
      assert.equal(
        runs("publish", {
          github,
          inputs,
          needs: { ...needs, "verify-release": { result } },
        }),
        expected,
      );
    assert.equal(runs("publication", { github, inputs, needs }), true);
  });

  test("the recognition check runs between releasing and the next candidate", () => {
    const steps = job("release-please");
    const order = [
      "skip-github-pull-request: true",
      "node scripts/release-publication.mjs recognized",
      "id: release-pr",
    ].map((text) => steps.indexOf(text));
    assert.ok(order.every((index) => index > 0));
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
    );
  });

  test("the outcome job judges the result of Publish", () => {
    const outcome = job("publication");
    assert.match(outcome, /needs: \[release-please, verify-release, publish\]/);
    assert.match(outcome, /PUBLISH_RESULT: \$\{\{ needs\.publish\.result \}\}/);
    assert.match(outcome, /BEFORE_SHA: \$\{\{ github\.event\.before \}\}/);
    assert.match(outcome, /REQUESTED_TAG: \$\{\{ inputs\.release_tag \|\| /);
    assert.match(outcome, /node scripts\/release-publication\.mjs outcome/);
  });
});
