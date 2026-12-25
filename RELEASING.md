# Releasing the SDK

The four public packages share one version. The workspace root and the demo are private.

## npm authentication

Each package trusts the GitHub Actions workflow `publish.yml` in `tensorpass/aiconnect`, with permission to publish. The workflow runs on GitHub-hosted Ubuntu with OIDC (`id-token: write`), so no npm token is stored in GitHub. The repository must be public for npm provenance.

An npm maintainer with two-factor authentication configures each package once:

```bash
npm trust github @tensorpass/aiconnect-design --repo tensorpass/aiconnect --file publish.yml --allow-publish
npm trust github @tensorpass/aiconnect --repo tensorpass/aiconnect --file publish.yml --allow-publish
npm trust github @tensorpass/aiconnect-react --repo tensorpass/aiconnect --file publish.yml --allow-publish
npm trust github @tensorpass/aiconnect-elements --repo tensorpass/aiconnect --file publish.yml --allow-publish
```

## Version and validate

1. Update the root, demo and four package versions, their internal dependency versions, the `@tensorpass/aiconnect` dependency in `examples/vue/package.json`, the `version` of each `mcp-registry/*.server.json` record, and `package-lock.json` together. Published versions cannot be replaced. `npm run release:check` stops at a record or a Vue example dependency whose version differs from the root's.
2. Run `npm ci`, `npm audit --audit-level=high`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test` and `npm run release:check`.
3. Check the packed packages in a fresh consumer, including the `aiconnect` CLI, Node imports, React and the Web Components bundles.
4. Commit and push to `main`, and wait for CI to pass. A manual run of `publish.yml` on `main` also validates without publishing.
5. Publish the version's entry in the changelog at https://tensorpass.app/docs/changelog, under a heading `## <version>, <date>`. The GitHub Release takes its notes from there.

## Publish

Tag the checked commit as `v<version>` and push that tag. `publish.yml` verifies the tag, versions, metadata, packed files and tests before publishing design, core, React and elements in order, with provenance. Inspect the workflow and npm registry to confirm all four packages arrived.

Once the packages are published, the job `github-release` of `publish.yml` creates the tag's GitHub Release. `scripts/release-notes.mjs` reads the version's section from https://tensorpass.app/docs/changelog.md, and the job attaches `aiconnect.zip`, the WordPress plugin the first job packaged from the same build. From a clone, the same release takes:

```bash
npm ci && npm run build && integrations/wordpress/scripts/package.sh
node scripts/release-notes.mjs <version> > release-notes.md
gh release create v<version> --verify-tag --title v<version> --notes-file release-notes.md \
  integrations/wordpress/dist/aiconnect.zip
```

Once npm holds the version, measure the three scripts of `@tensorpass/aiconnect-elements` as jsDelivr serves them, and write the sizes in the README's section "Web Components quickstart for sites without React" and on https://tensorpass.app/docs/modules/web-components in the same change:

```bash
for f in aiconnect-elements aiconnect-loader aiconnect-callback; do
  url="https://cdn.jsdelivr.net/npm/@tensorpass/aiconnect-elements@<version>/dist/$f.js"
  echo "$f: $(curl -s "$url" | wc -c) bytes, $(curl -s -H 'Accept-Encoding: gzip' "$url" | wc -c) with gzip"
done
```

The Vue example has a lockfile of its own, which can name a version only once npm holds it. In the same change, run `npm install --package-lock-only --ignore-scripts` in `examples/vue`.

When the changelog has no section for the version, that job fails and npm keeps the packages. Publish the entry, then rerun the failed job from the workflow run's page, or run the commands above from a clone with `gh` signed in.

The same tag runs `mcp-registry.yml`, which publishes `io.github.tensorpass/aiconnect-docs` and `io.github.tensorpass/tensorpass-account` to the MCP Registry under the tag's version. `scripts/publish-mcp-records.sh` skips a record the registry already lists at that version, so pushing the tag again to rerun the npm publish also ends green.

Version 0.1.0 was first published manually. Version 0.1.1 adds repository metadata and the automated release setup; provenance applies to versions published through the workflow.
