# Marketplace, onboarding and publishing

Owner round 28 item 5. Research: [docs/research/marketplace-2026-12-05.md](../../docs/research/marketplace-2026-12-05.md).
Status tags as in [plans/README.md](../README.md). Rows marked `OPEN` wait for the maocode lead.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                       | Status    |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| D1  | The build carries its own catalog: `regen` writes `plugins/plugin-manager/src/marketplace.gen.json` from every `plugins/*/features.json` and `docs/catalog/<id>.md` (pitch, use cases, features, screenshot pairs), and the `plugins.catalog` query serves it joined with the live registry. Discover never depends on `docs:build`. | DECIDED   |
| D2  | One catalog on every channel: `plugins.catalog` is the source for the web Discover page, `mao plugins catalog` (generated) and an agent's tool. `mao plugins discover` keeps reading the docs projection until it moves onto `plugins.catalog` (chunk M5).                                                    | DECIDED   |
| D3  | Built-in screenshots are served by `plugins.asset` only when the catalog names the file and the file exists beside the checkout; a release binary that ships none says so with the docs URL. Shipping screenshots inside a release (the artifacts are over 100 MB today) is not done.                                                | PREFERRED |
| D4  | Discover replicates Raycast/VS Code: search on top, area chips, cards with a one-click switch, a details page with "Adds" (`plugins.anatomy`), features, screenshots, use cases and setup steps; switching off previews `plugins.impact`.                                                                    | DECIDED   |
| D5  | `plugins.install` reads every form a person types: `name`, `name@range`, `@scope/name` (npm), `npm:<spec>`, `github:owner/repo#ref`, git URLs, `https://….tgz` / `.tar.gz` (tarball, through `npm pack <url>`), `./path`. A bare word that names an installed plugin still says so instead of fetching.       | DECIDED   |
| D6  | `mao plugins publish` starts with GitHub only: validate the manifest, check the tree is clean and tagged, and print the one line others install with (`mao plugins add github:owner/repo#vX.Y.Z`). It pushes nothing unless `--push` is given.                                                                  | DECIDED   |
| D7  | A public index: a static `index.json` (id, source, version, integrity, pitch, screenshots) in a GitHub repo, read by Discover as a second catalog source, or atproto records (`app.maocode.plugin.release`) aggregated by a feed.                                                                              | OPEN      |
| D8  | Which registry maocode recommends for npm-style publishing: npm itself, vlt (managed, free public mirror) or JSR (tokenless OIDC from GitHub Actions).                                                                                                                                                          | OPEN      |
| D9  | Ratings, install counts and reviews: none until D7 picks an index that can count them.                                                                                                                                                                                                                        | DEFERRED  |
| D10 | Onboarding order (`mao setup` and the web first run): import accounts from DSH → first project → first thread → the plugins' own steps; every step skippable; done drops you into the thread.                                                                                                                  | DECIDED   |
| D11 | Should the first run offer a "recommended plugins" step (Raycast) with toggles for off-by-default plugins, or leave that to Discover?                                                                                                                                                                         | OPEN      |
| D12 | Signed plugins: require a signature (sigstore / a did:key in the manifest) for non-local sources, or keep integrity hashes only.                                                                                                                                                                               | OPEN      |

## Chunks

| Chunk | What                                                                                                   | Proof                                                              | State       |
| ----- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ----------- |
| M1    | `marketplace.gen.json` generator in `regen`; `plugins.catalog` query; `plugins.asset` serves catalog-named built-in screenshots | `plugins/plugin-manager/test/catalog.test.ts`                      | landed (r28)     |
| M2    | Discover page: search, area chips, cards with switch, details (adds, features, screenshots, steps)     | `apps/web/test/discover.test.ts`, desktop + phone screenshots      | landed (r28)     |
| M3    | `plugins.install` source forms (D5)                                                                     | `plugins/plugin-manager/test/source-forms.test.ts`                       | landed (r28)     |
| M4    | `mao plugins publish` for GitHub (D6)                                                                   | `plugins/plugin-manager/test/publish.test.ts`, CLI recording       | landed (r28)     |
| M5    | `mao plugins discover` reads `plugins.catalog`; drop the docs-projection read and `embedded-catalog.ts` | CLI recording                                                      | not started |
| M6    | Onboarding order (D10) in `mao setup` and the web first run                                            | `packages/capability-builtins/test/onboarding-import-dsh.test.ts`, `apps/cli/artifacts/setup-import-dsh.txt` | import-dsh step landed; Linear-style one-question screens, theme and ⌘K steps open |
| M7    | Second catalog source (D7) and `--registry` pass-through (D8)                                          | after the owner decides                                            | blocked     |

Resume here: M5 (`mao plugins discover` onto `plugins.catalog`), then the rest of M6 (Linear-style one-question screens) once the lead answers D7, D8, D11 and D12.
