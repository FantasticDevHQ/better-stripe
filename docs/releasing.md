# Maintaining release descriptions

Release Please reads a release PR's description when its normal release workflow
creates a tag. It needs standalone `---` lines around the version notes. Replacing
the description with review evidence can make a merged release PR unrecognizable,
skip publication and cause the existing automation to generate another release.
A successful workflow with a skipped Publish job does not establish publication.

Prefer PR comments for test logs, review evidence and acceptance updates. Keep the
generated description intact. When release notes need an editorial correction,
keep the exact candidate version, notes boundaries and existing checked acceptance
evidence. The local helper builds the description without writing to GitHub:

```sh
node scripts/release-description.mjs build 0.37.0 evidence.md CHANGELOG.md > release-body.md
node scripts/release-description.mjs check 0.37.0 release-body.md
```

Use the candidate's actual package version instead of the example version. The
helper selects only that version's changelog notes. It appends the supplied evidence
unchanged after the closing delimiter. It refuses missing notes, conflicting
version headings, HTML details/summary release selectors inside notes, and evidence
containing standalone separators, which would change
Release Please's parse boundaries. Resolve such input explicitly before updating a
PR. This local check supports a single-package release; it does not claim to parse
all Release Please formats.

Before changing a release PR description, save its current body and preserve all
reviewer acceptance and evidence. Run the local check again on the fresh remote
body after updating it. Do not replace a newer reviewed body with an older local
copy. Preserve the generated footer and any bot metadata. Independent acceptance
and the exact-head merge guard still apply. This helper does not merge, enable
auto-merge, create tags, invoke workflows or publish npm packages.

The 0.36 description incident demonstrated this failure. Its run skipped Publish;
the next generated 0.37 PR automatically merged before independent candidate
acceptance. Keep that timing distinction in the release evidence. Correct inaccurate
notes through an ordinary reviewed PR and complete the normal reviewed release and
public-artifact verification before application adoption. Never substitute a local
tarball, a workflow conclusion or a later audit for the required public artifact or
premerge acceptance.

## Compiled public exports

`pnpm build` compiles the package and runs `scripts/check-public-exports.mjs`
against the emitted public SDK, React and testing exports using Node's standard
ESM resolver. It performs no provider calls. Keep this check in the existing
build path: bundled source tests and successful Convex registration did not catch
the extensionless import exposed by the public SDK in 0.47.0. Use explicit `.js`
extensions for reachable relative imports; do not hide failures behind a custom
resolver. A corrected local build is candidate evidence; verify the normal
published artifact before application adoption.

The same check fails the build when `dist` contains test or fixture outputs
(`scripts/check-dist-artifacts.mjs`). `tsconfig.build.json` excludes test-only
sources by pattern (`*.test.*`, `*.fixture(s).ts`, `*TestHelpers.ts` and
`test-fixtures/` directories), and `src/.npmignore` lists the
same patterns so the published `src` tree holds only the sources that the shipped
source and declaration maps point at. Name new test-only files to match one of
those patterns. `tsc` never deletes outputs, so a `dist` left by an earlier build
can fail this check; run `pnpm run build:clean`.

## Release workflow

Releases are automated with [Release Please](https://github.com/googleapis/release-please-action) and published to npmjs.com as `@fantastic.dev/better-stripe`. **Don't bump the version or edit `CHANGELOG.md` by hand.**

1. **Give every PR a Conventional Commit title** (it becomes the squash-merge commit):
   - `fix: …` makes a patch release.
   - `feat: …` makes a minor release.
   - `feat!: …` (or a `BREAKING CHANGE:` footer) makes a minor release while the package is pre-1.0.
   - `docs:`, `chore:`, `ci:`, `refactor:`, `test:`, `build:` and `perf:` appear in the changelog too. On their own they still open a patch release PR, which auto-merges once its required checks pass.

   Write the title for consumers of the package: it becomes the changelog entry. A title that isn't a Conventional Commit is left out.

2. **On merge to `main`**, the `Release` workflow opens or updates a release PR that bumps `package.json`, `CHANGELOG.md`, the README version line and `.release-please-manifest.json`. It removes internal tracker IDs and links from the generated changelog (the prefixes in `scripts/internal-references.mjs`), formats it with the repository's pinned Prettier and commits any formatting changes through the release GitHub App, so CI validates the formatted branch. An already formatted changelog creates no extra commit. After formatting, the workflow enables squash auto-merge for the generated release PR using the release GitHub App.

   Release PRs meet the [PR standard](pull-request-standard.md) like any other PR; the validator has no bot exemption. Release PR titles carry the configured release ticket (`pull-request-title-pattern` in `release-please-config.json`); a title ticket is optional under the PR standard, but this one links release PRs to the release ticket. Release Please parses that title again after merge, so keep the pattern and the title in step. Before formatting, `scripts/release-pr-standard.mjs` appends the required sections after the generated body, leaving the generated description, its standalone `---` delimiters and the footer unchanged. The Summary declares the ticket with `Relates to`, and the workflow run serves as evidence and agent identity. The script then amends the release commit so its body ends with `No-ticket: automated release` (skipped when already present), keeping the author and subject, and force-pushes it with a lease using the App token so CI runs on the new head. The formatting commit carries the same footer.

3. **Auto-merge waits for green checks**. The active `main` ruleset requires `ci`, `Shadscan UI quality gate (100)`, `codegen`, `Repository quality gates` and `Real app backend isolation`, with no bypass actors, and the organization ruleset requires `Org PR standard`. Failed or pending required checks prevent merging. Once GitHub merges the generated release PR, the resulting `Release` workflow run tags the version, creates the GitHub release and publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers) with provenance. There's no npm token.

   The workflow fails instead of passing quietly when a release is lost. After the tagging step, it requires a tag for the version in the pushed manifest; a merged release PR that Release Please could not recognize stops there, before another candidate is generated. The final **Publication outcome** job fails when a merged release, pushed tag or requested `release_tag` did not end in a successful Publish. On ordinary pushes it reports `No publication`. If another run already published the merged version, it accepts that only once npm lists the version. Both checks are in `scripts/release-publication.mjs`.

Release policy lives in `release-please-config.json`. Keep the workflow file named `release.yml`, because the trusted publisher on npmjs.com is bound to that filename. A manually pushed `vX.Y.Z` tag also publishes, but only if it matches `package.json` and `CHANGELOG.md` has a section for it (`scripts/release-notes.mjs`). Verification runs on UbiCloud in four single-worker test shards, with build, typecheck,
lint and codegen checks retained. Publish waits for every shard to succeed and
rebuilds the same tag on GitHub-hosted `ubuntu-24.04`. npm rejects provenance from
self-hosted runners, including UbiCloud; keep OIDC and provenance enabled and the
workflow filename unchanged. Neither the test worker count nor the 20-minute
job timeout needs to increase.

If publishing fails after the GitHub release is created, check the exact npm version
first: a published version can't be overwritten. Use **Re-run failed jobs** for a
transient failure. If the workflow itself needed fixing, rerunning the old run
still uses its old workflow. Instead dispatch `Release` from the corrected `main`
with `release_tag` set to the existing tag, for example `v0.119.0`. This skips
Release Please, verifies the existing tag through every release check, then
publishes it without moving the tag or creating another GitHub release. Leave
`release_tag` empty for ordinary Release Please maintenance. After publication,
verify the exact version, tarball, provenance and intended dist-tag on npm;
a GitHub release or a green run with Publish skipped is insufficient.

### Recovering an unpublished release

Don't edit the title of a release PR: another ticket in the title can still pass
the PR standard, but Release Please then no longer recognizes the merged PR. If
the `Release PR` job reports an unrecognized release, restore the merged PR's
title to the `pull-request-title-pattern` form and its body to the generated
delimiters, keep its `autorelease: pending` label, and use **Re-run failed jobs**.
If the tag already exists, dispatch `Release` with `release_tag` as above.

`scripts/release-publication.test.mjs` runs Release Please itself against this
repository's configuration. Its exact `release-please` version must match the one
bundled in the pinned `release-please-action`, so update them together.

The private `example` workspace isn't published.
