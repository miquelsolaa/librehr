# Releasing LibreHR

This guide is for maintainers. Creating a tag or a release is a maintainer
action; automation never does it on its own.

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
   docker pull ghcr.io/<IMAGE_NAMESPACE>/librehr-api:0.1.0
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
docker buildx imagetools inspect ghcr.io/<IMAGE_NAMESPACE>/librehr-api:0.1.0
docker buildx imagetools inspect ghcr.io/<IMAGE_NAMESPACE>/librehr-api:0.1.0 --format '{{ json .Provenance }}'
docker buildx imagetools inspect ghcr.io/<IMAGE_NAMESPACE>/librehr-api:0.1.0 --format '{{ json .SBOM }}'
```
