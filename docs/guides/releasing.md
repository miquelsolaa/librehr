# Releasing LibreHR

This guide is for maintainers. Creating a tag or a release is a maintainer
action; automation never does it on its own.

## Versions

LibreHR has one product version, [Semantic Versioning](https://semver.org/)
`X.Y.Z` (pre-releases `X.Y.Z-rc.N`). The root `package.json` and every
workspace package (`apps/*`, `packages/*`, `ee/*`) carry it. Every package is
private and nothing is published to npm, so there are no per-package versions
and no changesets. The release tag is `vX.Y.Z`, and the container images are
tagged `X.Y.Z` and `X.Y`.

Contributors record changes by hand under `## [Unreleased]` in `CHANGELOG.md`,
in the Keep a Changelog groups `Added`, `Changed`, `Fixed`, `Security` and
`Upgrade notes` (see `CONTRIBUTING.md`), plus `Known limitations` for what a
release knowingly ships without. v1.0, the first release, has
`Configuration for new installations` instead of `Upgrade notes`, since there
is nothing to upgrade from. That section becomes the release notes, every
group included.

## Release runbook

1. **Freeze.** Agree on the commit to release. For the first release the
   gate is: the release-ops pull requests and the P0 fixes of the security and
   auth audit areas are merged. Nothing else merges to `main` until the tag is pushed.
   Before the very first release, complete
   [Before the first tag](#before-the-first-tag-one-time).
2. **Prepare the release pull request.** On a branch from `main`
   (`chore/release-X.Y.Z`):

   ```bash
   pnpm release:prepare X.Y.Z            # or: --date YYYY-MM-DD
   pnpm release:notes X.Y.Z              # read the notes as they will appear
   ```

   `release:prepare` sets `X.Y.Z` in every `package.json`, makes `X.Y.x` the
   only supported line in `SECURITY.md`, regenerates the OpenAPI document and
   client (their version comes from `packages/contracts/package.json`), and
   renames `## [Unreleased]` to `## [X.Y.Z] - <date>` (UTC today by default),
   opening a new empty Unreleased section. Other files that name a version are
   written version-neutral (`X.Y.Z`); `docs/status.md` is a dated snapshot, so
   refresh it by hand in the release pull request. The entries are not changed. It refuses a
   version that is not plain semver (no leading `v`), that is not newer than
   every version already in `CHANGELOG.md`, or an empty Unreleased section,
   and then writes nothing. Review the notes: group stray entries, check the
   `Upgrade notes` (for v1.0, `Configuration for new installations`) and
   `Known limitations` (for v1.0 the council requires
   the no-independent-review disclaimer and every `accept-with-note`
   decision there, `docs/plans/v1.0-council.md` D-0), then commit with sign-off
   (`chore(release): X.Y.Z`) and open the pull request.

3. **Merge** it once CI is green, and run the backup and restore drill
   (`nightly-restore-test.yml`, `workflow_dispatch`) on `main`.
4. **Tag** the merge commit with a signed, annotated tag and push only that
   tag:

   ```bash
   git switch main && git pull --ff-only
   git tag -s vX.Y.Z -m "LibreHR vX.Y.Z"
   git tag -v vX.Y.Z
   git push origin vX.Y.Z
   ```

5. **Watch** the "Container Images" run of the tag (below). When it succeeds,
   the "Release" workflow starts by itself and creates the GitHub Release.
6. **Check the published release** from a clean machine: pull the images
   (`docker pull ghcr.io/<IMAGE_NAMESPACE>/librehr-api:X.Y.Z`), start them with
   `LIBREHR_VERSION=X.Y.Z` and `LIBREHR_IMAGE_PREFIX` as in `docs/guides/self-hosting.md`, and confirm
   that every service is healthy and the sign-in page loads. The "Container
   Images" workflow already runs this smoke test against the published
   images; repeat it by hand for the first release and after any change to
   the compose file.

If the tag is wrong (for example it does not match `package.json`), the
"Container Images" run fails before pushing anything. Delete the tag
(`git push origin :refs/tags/vX.Y.Z`, then `git tag -d vX.Y.Z`), fix `main`
and tag again. Never move or delete a tag whose images or release were
published: release a new patch version instead.

## Container images

Pushing a tag `vX.Y.Z` runs `.github/workflows/images.yml`, which:

1. checks that the tag matches the `version` in the root `package.json`, and
   that the repository variable `IMAGE_NAMESPACE` is set to the repository's
   owner;
2. builds the Community edition `api`, `worker` and `web` images for
   `linux/amd64` and `linux/arm64` (Business edition images are not
   published);
3. pushes them to `ghcr.io/<IMAGE_NAMESPACE>/librehr-{api,worker,web}` with the tags
   `X.Y.Z` and `X.Y` (the minor tag is skipped for pre-releases such as
   `v0.2.0-rc.1`), and **never** `latest`. Each image gets a BuildKit
   provenance attestation (`mode=max`) and an SBOM attestation;
4. starts the pushed images with `infra/compose/docker-compose.yml` exactly as
   an operator does, and requires every service to become healthy and
   `/readyz` to answer.

It only needs the workflow's own `GITHUB_TOKEN` (`packages: write` for the
build job); there is no other secret and no signing service.

### Before the first tag (one-time)

1. **Choose a namespace the project controls**, move the repository there if
   needed, and set the repository variable `IMAGE_NAMESPACE` (Settings >
   Secrets and variables > Actions > Variables) to it. `GITHUB_TOKEN` can
   only create packages in the namespace of the repository's owner, so the
   workflow refuses to push while the variable is unset or names anyone
   else. Check first that nobody else already owns the name: an existing
   GitHub user or organization of that name means operators would pull
   someone else's images. Nothing defaults to a namespace: the compose file
   requires `LIBREHR_IMAGE_PREFIX`, and the release notes give its value.
   If the repository moves, GitHub redirects the old URL; update the clone
   URL in `docs/guides/self-hosting.md`.
2. **Dry-run the build.** In Actions, run "Container Images" with
   `workflow_dispatch` on `main`, leaving `push` unchecked. It builds both
   architectures of every image and pushes nothing. (It also runs on every
   pull request that changes the workflow.)
3. After the first tag has pushed the images, **make the three packages
   public** (organization > Packages > `librehr-api` > Package settings >
   Change visibility), and link each one to the repository if GitHub did not
   do it. New packages start private, and operators pull without logging in.
   Check from a machine that is not logged in to GHCR:

   ```bash
   docker pull ghcr.io/<IMAGE_NAMESPACE>/librehr-api:X.Y.Z
   ```

Image names are effectively permanent once operators depend on them; do not
rename the namespace or the packages after the first release.

### Re-running a release

If the build failed for a transient reason, re-run the failed jobs of the
workflow run. To rebuild an existing tag from scratch, run "Container
Images" with `workflow_dispatch` on the tag ref with `push` checked. A push
from any ref that is not a `v*.*.*` tag is refused.

### Checking a published image

```bash
docker buildx imagetools inspect ghcr.io/<IMAGE_NAMESPACE>/librehr-api:X.Y.Z
docker buildx imagetools inspect ghcr.io/<IMAGE_NAMESPACE>/librehr-api:X.Y.Z --format '{{ json .Provenance }}'
docker buildx imagetools inspect ghcr.io/<IMAGE_NAMESPACE>/librehr-api:X.Y.Z --format '{{ json .SBOM }}'
```

## GitHub Release

`.github/workflows/release.yml` runs when a "Container Images" run triggered
by a tag push succeeds. It checks that the tag matches `package.json` and
points at the built commit, then:

1. takes the notes from the `## [X.Y.Z]` section of `CHANGELOG.md`
   (`pnpm release:notes X.Y.Z`) and appends the image names;
2. generates a CycloneDX SBOM of the source tree
   (`librehr-X.Y.Z-sbom.cdx.json`);
3. creates the release "LibreHR vX.Y.Z" on the existing tag with the notes
   and the SBOM attached. A version with a pre-release suffix
   (`X.Y.Z-rc.N`) is marked as a pre-release and never as the latest
   release.

The release job only has `contents: write` and runs no repository code. If
a release already exists for the tag, the workflow fails instead of
overwriting it; edit the release on GitHub instead.

If the images were rebuilt with a dispatched "Container Images" run, the
"Release" workflow does not start by itself. Run "Release" with
`workflow_dispatch` on the tag ref, `version` `X.Y.Z` and `dry_run`
unchecked. It refuses unless a successful "Container Images" run exists for
the tagged commit.

### Dry run

Run "Release" with `workflow_dispatch` on any branch with `dry_run` checked
(the default) and `version` set to `Unreleased` (or an existing `X.Y.Z`
section). It builds the notes and the SBOM and uploads them as the workflow
artifact `release-<version>` without creating anything. Locally,
`pnpm release:notes Unreleased` prints the pending notes.
