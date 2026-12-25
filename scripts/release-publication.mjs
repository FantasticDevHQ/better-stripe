#!/usr/bin/env node
// Keep a green Release run from hiding an unpublished release. Release Please
// only logs an error when it cannot recognize a merged release PR (for example
// after its title was changed), and a skipped Publish job does not fail a run.
//   recognized: after Release Please's release step, the version in the pushed
//     manifest must have a tag. Runs before the next candidate is generated.
//   outcome: in the last job, a run that owed a publication must have published.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const manifestFile = ".release-please-manifest.json";
const recovery = "See docs/releasing.md, 'Recovering an unpublished release'.";
const isTag = (tag) => /^v\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(tag ?? "");

function manifestVersion(text) {
  const version = JSON.parse(text)["."];
  if (!isTag(`v${version}`))
    throw new Error(`${manifestFile} has no valid version for the package.`);
  return version;
}

/** Fail unless the released version on this commit is tagged. */
export async function requireRecognizedRelease({
  version,
  releaseCreated,
  tagName,
  tagExists,
}) {
  const tag = `v${version}`;
  if (releaseCreated && tagName === tag)
    return `${tag} was tagged in this run.`;
  if (await tagExists(tag)) return `${tag} is already tagged.`;
  throw new Error(
    `The manifest on this commit is at ${version}, but ${tag} does not exist: Release Please did not recognize the merged release PR, so nothing would be published. ${recovery}`,
  );
}

/**
 * Decide whether this run owed a publication and, if so, require it.
 * `requestedTag` is a manual release_tag or a pushed tag. `version` and
 * `previousVersion` are the manifest versions after and before a push to main.
 */
export async function requirePublication({
  requestedTag = "",
  releaseCreated = false,
  tagName = "",
  version,
  previousVersion,
  releaseResult,
  publishResult,
  onRegistry,
}) {
  const releaseMerged = !!previousVersion && version !== previousVersion;
  const tag =
    requestedTag ||
    (releaseCreated ? tagName : "") ||
    (releaseMerged ? `v${version}` : "");
  if (!tag && !releaseCreated)
    return "No publication: this run only maintained the release PR.";
  if (!isTag(tag))
    throw new Error(`"${tag}" is not a vX.Y.Z release tag; nothing published.`);
  if (publishResult === "success") return `Published ${tag}.`;
  // An earlier run can tag and publish a release PR that merged while that run
  // was in progress, and a full re-run finds the release already tagged. Only
  // the registry can then prove the publication.
  if (
    !requestedTag &&
    !releaseCreated &&
    releaseResult === "success" &&
    publishResult === "skipped" &&
    (await onRegistry(tag.slice(1)))
  )
    return `${tag} was already published by another run.`;
  throw new Error(
    `${tag} was not published: Publish ended as "${publishResult}". ${recovery}`,
  );
}

const git = async (args) => (await execute("git", args)).stdout;

const tagExists = async (tag) =>
  (await git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`])).trim() !==
  "";

/** npm can take several minutes to list a version after accepting it. */
export async function waitForRegistry(
  version,
  {
    attempts = 20,
    request = fetch,
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const { name } = JSON.parse(readFileSync("package.json", "utf8"));
  const url = `https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`;
  for (let attempt = 1; ; attempt++) {
    const response = await request(url).catch(() => undefined);
    if (response?.ok) return true;
    if (attempt >= attempts) return false;
    await wait(30_000);
  }
}

/** Manifest version before the push, or undefined for other events. */
async function versionBefore(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "") || /^0+$/.test(sha)) return undefined;
  await git(["fetch", "--quiet", "--depth=1", "origin", sha]);
  return manifestVersion(await git(["show", `${sha}:${manifestFile}`]));
}

async function main(mode, env) {
  const version = manifestVersion(readFileSync(manifestFile, "utf8"));
  const release = {
    version,
    releaseCreated: env.RELEASE_CREATED === "true",
    tagName: env.TAG_NAME,
  };
  if (mode === "recognized")
    return await requireRecognizedRelease({ ...release, tagExists });
  if (mode !== "outcome")
    throw new Error("Usage: release-publication.mjs recognized|outcome");
  return await requirePublication({
    ...release,
    requestedTag: env.REQUESTED_TAG,
    previousVersion: env.REQUESTED_TAG
      ? undefined
      : await versionBefore(env.BEFORE_SHA),
    releaseResult: env.RELEASE_RESULT,
    publishResult: env.PUBLISH_RESULT,
    onRegistry: waitForRegistry,
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(`::notice::${await main(process.argv[2], process.env)}`);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
