# Registries: paste a URL and the local marketplace populates

> Status (2026-12-14): **open**. Owner ask 2026-12-13 01:00: "registries/marketplace … where we can just add urls & it
> properly populates the local marketplace; that way we could really foster a whole ecosystem."
> The first version of this already landed on `main` (r28 chunk M9, `4bb6441573`, marketplace-plan D14): several catalog
> sources, per-source fetch/cache, `addSource`/`removeSource` on every channel and the Discover Catalogs group. This plan
> records what that version does, what is still missing between it and the ask, and the slices that close the gap.

## What exists (verified on `main` `ffcb812f`)

| Piece                          | Where                                                                                                                                                                                                                                                                                                                                                                                | State                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Source list, defaults          | `plugins/plugin-manager/src/plugin-index.ts:19-20` (`catalog.sources`, default `[{ url: …/notrecode.catalog.json, name: 'notrecode' }]`)                                                                                                                                                                                                                                              | ✓                                                                                                                         |
| What a source may be           | `plugin-index.ts:29-36`: https URL, `github:owner/repo[#ref][:path]` (raw.githubusercontent, ref HEAD, path `notrecode.catalog.json`), plain http on loopback only                                                                                                                                                                                                                    | ✓                                                                                                                         |
| Registry document              | `plugin-index.ts:50-75`: `{ version: 1, plugins: [...] }`; one `IndexRelease` per plugin (`id, name, description, source, version, integrity?, pitch?, area?, tags?, icon?, recommended?, useCases?, features?, screenshots?, signature?, manifest?`); malformed entries are skipped one by one (`:73-75`, `:208-211`)                                                              | ✓ v1 only                                                                                                                 |
| Fetch, cache, backoff, offline | `plugin-index.ts:156-192`, `:219-249`: 4 at a time, 5 s timeout, one file per source under `<home>/cache/plugin-index/<hash>.json` for `catalog.maxAgeHours` (6), 1 min retry backoff, last copy on failure (`stale`), the build's copy for the default URL (`:141-143`, `:245-246`)                                                                                                  | ✓                                                                                                                         |
| Merge, shadowing, source       | `plugin-index.ts:251-263`: first source in list order wins an id, later ones report it in `shadowed`; every entry carries `listedBy` (`marketplace.ts:64,91`)                                                                                                                                                                                                                        | ✓                                                                                                                         |
| Reads                          | `contracts.ts:1188-1213` `MarketEntry` (incl. `listedBy`, `signature`), `:1230-1242` `MarketSourceStatus`, `:1244-1290` `plugins.catalog`, `.sources`, `.addSource`, `.removeSource`                                                                                                                                                                                                 | ✓                                                                                                                         |
| Add / remove wiring            | `plugin.ts:614-635` (URL form + duplicate name/URL checks, writes the whole config, reloads), `:636-650` (removal; installed plugins stay)                                                                                                                                                                                                                                             | ✓                                                                                                                         |
| CLI                            | generated from the operations: `notre plugins catalog sources`, `add-source <url> [--name]`, `remove-source <source>`; recording `apps/cli/artifacts/plugins-catalog-sources.txt`, test `apps/cli/test/discover.test.ts:140-190`                                                                                                                                                     | ✓                                                                                                                         |
| Web Discover                   | Catalogs group (`plugins/plugin-manager/src/ui/discover/discover.ts:1316-1364`): one row per source with state glyph, count, remove; an address field adds one (`WriteSource`, `:353-374`); the note above the grid offers Refresh (`:1371-1395`); cards name their catalog when there are ≥2 (`:1014-1018`)                                                                              | ✓                                                                                                                         |
| Tests                          | `plugins/plugin-manager/test/catalog-sources.test.ts` (local fixture server: merge order, shadowing, one source down, per-source cache, add/list/remove), `plugin-index.test.ts` (resolveSource, bundled catalog), `apps/web/test/discover-index.system.test.ts:163-260` (two catalogs, card catalog names, add a down source from the UI, remove it)                                 | ✓                                                                                                                         |
| Public seed registry           | `plugins/plugin-manager/registry/notrecode.catalog.json`: `{ "version": 1, "plugins": [] }`                                                                                                                                                                                                                                                                                          | ⚠ empty: the default source lists nothing                                                                                 |
| Format documentation           | `plugins/plugin-manager/README.md:41-43` says where to host one and how it is read; no page states the JSON shape, the rules, or how to publish one                                                                                                                                                                                                                                  | ⚠                                                                                                                         |

## The gap to "paste a URL → the local marketplace populates"

1. **A wrong URL sticks.** `plugins.catalog.addSource` checks only the address form (`plugin.ts:619-623`): a typo, a 404,
   an HTML page or a `version: 2` document is written to `catalog.sources` and shows up as an `unreachable` row. There is
   no "this URL answers, it lists 12 plugins, 3 of them new" before it is kept, and no undo beyond removing it again.
2. **Nothing filters by registry.** Entries carry `listedBy`, cards show it at ≥2 sources, but the filter column's
   "Source" facet means built-in / installed / listed-only (`discover.ts:1186-1188`, `:1191`); `listedBy` is not a facet.
   With two catalogs a person cannot ask "what does the team registry add?".
3. **Integrity is decorative.** An index release may carry `integrity`, and a signature covers it (`plugin-index.ts:99-105`),
   but `plugins.install` has no expected-integrity input (`contracts.ts:219-227` `InstallInput`) and verifies only the
   lockfile's own hash on reinstall (`manager.ts:1009-1021`). A registry can publish a hash and serve other bytes.
4. **The document is plugin-only.** An ecosystem is plugins + packs (bundles of agents/skills/triggers) + themes. The
   index has no `packs` or `themes` section, no `versions` list per plugin (one version per entry), and no schema for
   "what this entry needs" beyond the opaque `source` string. This is where "foster a whole ecosystem" is decided.
5. **The seed is empty.** The default registry exists but lists no plugin, so a fresh installation's Discover is exactly
   the built-ins.
6. **Smaller:** per-source refresh is all-or-nothing (`plugins.catalog { refresh }` refetches every source); the source
   row shows the release count, not how many of them are new; removal is immediate with no undo; adding refuses a URL
   whose *name* collides but does not say which rows the source would shadow.

## Decisions this plan needs

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                   | Status     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| R1  | Keep the names already on every channel: a **registry** is a `notrecode.catalog.json` source; the operations stay `plugins.catalog*` and the CLI stays `notre plugins catalog …`. No parallel "registries" command group: one concept, one registry of sources (pre-release: no alias).                                                                                       | DECIDED    |
| R2  | A registry is **untrusted data**: adding one changes nothing but a source row; installing still goes through `plugins.install` and its grants/approvals, and a signature is shown, never enforced (marketplace-plan D12).                                                                                                                                                    | DECIDED    |
| R3  | Adding a URL validates it first and shows what it would add (count + new ids + shadowed ids); a source that does not answer can still be added on a second, explicit press ("Add anyway"), so an offline or private registry is never a dead end.                                                                                                                        | PREFERRED  |
| R4  | Registry document **version 2** adds `packs` and `themes` beside `plugins`, a `versions[]` list per plugin release, and `requires` (minimum notrecode version). Version 1 documents stay valid and are read as `{ plugins }` only; an unknown version is a row saying so, never a failed page.                                                                             | PREFERRED  |
| R5  | `integrity` becomes binding when present: `plugins.install` takes `expectedIntegrity`, Discover passes the index's hash, and a mismatch refuses before anything is written to `plugins.lock.json`. Absent hash: install as today. Built 2026-12-14 (S5).                                                                                                                        | DECIDED    |
| R6  | The seed registry stays in this monorepo (`plugins/plugin-manager/registry/notrecode.catalog.json`, default source) until the first third-party entries exist; hosting moves to a stable URL (`registry.notrecode.dev`) with a signed index when there is something to sign. Publishing a registry is documented, not a separate product.                                | PREFERRED  |

## Slices (each one revision, failing-first)

| Slice | What                                                                                                                                                                                                                                                                                                                      | Proof                                                                     | State |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----- |
| S1    | **Landed (M9).** Server: source list, per-source fetch/validate-on-read/cache/backoff, merge with `listedBy` and `shadowed`, `plugins.catalog` + `.sources` + `.addSource` + `.removeSource`.                                                                                                                                  | `catalog-sources.test.ts`, `plugin-index.test.ts`                          | ✓ `4bb6441573` |
| S2    | **Landed (M9).** CLI + web: generated `notre plugins catalog sources/add-source/remove-source`, Discover's Catalogs group with rows, state, count, remove and an address field.                                                                                                                                             | `apps/cli/test/discover.test.ts`, `apps/cli/artifacts/plugins-catalog-sources.txt`, `discover-index.system.test.ts` | ✓ `4bb6441573` |
| S3    | **Validate before add.** New query `plugins.catalog.checkSource { url }`: fetches the URL now (never a cached copy), answers `{ source, adds: [{id, name}], shadowed: [{id, name}] }` and writes nothing. `addSource` unchanged (permissive, scriptable). Web: Add runs the check, shows one line ("12 plugins · 3 new · 2 shadowed" or the failure with "Add anyway"), then Add persists; Cancel clears. CLI: `notre plugins catalog check-source <url>`. | `plugins/plugin-manager/test/catalog-check.test.ts` (local fixture: valid/down/not-a-catalog/never-echoed form, no config write, cache reuse), `apps/web/test/discover-index.system.test.ts` (preview line, then row), `apps/cli/test/discover.test.ts` + artifact | ✓ |
| S4    | **Filter and group by registry.** Discover gains a `registries` facet: one box per source with its count, `listedBy` decides membership, a "No registry" box for built-ins/local plugins; group by registry joins the Display menu's groupings; the URL carries `registries=team`. Cards keep naming their catalog (≥2 sources). | `discover.effect.test.ts` (facet + grouping; proven red against the previous `discover.ts`), `apps/web/test/discover-index.system.test.ts` (filter to `team`, URL rehydrates, phone sheet) | ✓ |
| S5    | **Binding integrity.** `plugins.install { source, expectedIntegrity? }` refuses a tree whose content hash differs before writing the lockfile; `MarketEntry` gains `integrity`; Discover installs pass it (`installInputOf`), and `notre plugins discover` prints the hash in its next command. Signatures stay shown, never enforced (D12). | `plugins/plugin-manager/test/install-integrity.test.ts` (wrong hash and a changed tree both refused, lockfile untouched; the published hash installs), `discover.effect.test.ts` (the mapping), `catalog-check.test.ts` (entry carries integrity), `apps/cli/test/discover.test.ts` + artifact | ✓ |
| S6    | **Document version 2.** `packs` and `themes` sections, `versions[]`, `requires`, one shared decoder with v1, an unknown version as a source row; docs page in `docs/guide` with the exact shape and a worked `github:` example.                                                                                                                                                              | `catalog-check.test.ts` (v2 release with `path`, a pack listed, an unknown version a row that says `version 1 or 2`), `publish.test.ts` (writes version 2 with `path`, keeps packs), `apps/cli/test/discover.test.ts` + artifact, `docs/guide/registry.md` | ◐ built: `path` + `packs` + v1/v2 + docs; `themes`, `versions[]` and `requires` deferred (no consumer) |
| S7    | **Seed and publish.** `notre plugins publish` writes the release's index entry (`--index <file>`, preview unless `--write`) so a publisher commits their own registry; the seed registry lists the plugin-author guide's own example (its first community-style release); docs name the hosting options.                                                                                                                     | `plugins/plugin-manager/test/publish.test.ts` (entry shape with the content hash and manifest URL, preview writes nothing, added then updated in place, a non-catalog file refused, a remote-less plugin refused), `plugins/plugin-manager/test/install-guide-plugin.test.ts` (the guide example installs from its folder and serves both UI modules), `apps/web/test/discover-seed.system.test.ts` (Discover installs it from a local mirror of the seed, 1280 and 390 px) | ◐ publish half landed; the guide example is installable; the seed entry pins the landed commit (see the update below) |
| S8    | **Per-source refresh, arrival counts and a source name.** `plugins.catalog.sources { refresh, source? }` refetches one source; a row says "3 new since the last fetch"; Refresh-all stays. The web's Add gains an optional name, so two registries on one host can both be added. | `catalog-sources.test.ts` (hits counted per URL), `discover.effect.test.ts` (named preview) | open |

Order: S3 → S4 (the ask's UX), then S5 (trust), S6/S7 (ecosystem), S8 (polish).

## Why the seed registry is empty (2026-12-14)

The lead asked for the default catalog to list NOTREcode's own optional first-party plugins if any is installable from
the repo, npm or git with a real integrity hash, and to name what blocks it otherwise. Nothing is installable today:

1. **There is no optional end-user plugin outside the default distribution.** `packages/runtime/distribution.json` lists
   132 plugin packages; every `plugins/*/package.json` name is in it except `@notrecode/storage-libsql`, and that one is
   not a plugin at all: no `notrecode.plugin.json`, `"private": true`, a storage layer library
   (`plugins/storage-libsql/package.json`). Listing a plugin that every default build already carries would duplicate
   the build catalog, and there is no first-party optional plugin to list instead.
2. **Nothing is published to npm.** The root `package.json` is `"private": true`, and `npm view
   @notrecode/plugin-manager version` answers `E404`: no first-party plugin has an npm release to install from.
3. **A monorepo subdirectory cannot be expressed by a registry entry.** The repo is public and tagged
   (`github.com/astahmer/NOTREcode`, tags `cli-v0.0.1` … `cli-v0.1.0`), and `plugins.install { source, path }` can install
   `plugins/storage-libsql` from a tag with `--path`. But the entry format has no subdirectory: `IndexRelease`
   (`plugins/plugin-manager/src/plugin-index.ts:50-69`) carries only `source`, `marketplace.ts` sets
   `entry.install = release.source`, and Discover's `installInputOf` passes source, grant and integrity — never a `path`
   (`plugins/plugin-manager/src/contracts.ts`, `plugins/plugin-manager/src/ui/discover/discover.ts`). `plugins.publish`
   even builds its share line with `--path` while the entry it writes drops it.
4. **No `v<plugin version>` tag exists** for those plugins, so `plugins publish` would also fail its `tagged` check
   (the repo tags are `cli-v*`).

**Update 2026-12-14 (lead):** the lead named a real installable example — the plugin-author guide's own
`docs/guide/hello-panel` (plugin id `scratchpad`). It had no manifest at all, so it was not installable; it now ships
`notrecode.plugin.json` (the two `ui.*` operations it contributes to) and exports `contracts`, which an isolated install
needs to match its `whenLoaded` contributions. `plugins.install`, `notre plugins add docs/guide/hello-panel` and the
Discover system test on a local mirror of the seed all prove it. The seed entry itself must pin a commit that is already
on the public remote, so it lands one revision after this one: pin that commit, compute the hash with `plugins publish`
and write the v2 entry with `path: docs/guide/hello-panel`. Until then the file stays empty, and the reason is a pinning
order, not an unusable plugin.

Until the seed entry lands, `plugins/plugin-manager/registry/notrecode.catalog.json` stays
`{ "version": 1, "plugins": [] }`. The only thing missing is a pinned ref that is already on the public remote; the
plugin itself is installable, has its hash, and is proven through Discover on a local mirror.

## Resolved here, not blocking

1. Offline: adding while offline is possible through "Add anyway"; the copy that answered last keeps answering (stale).
2. Dedupe: first-wins stays; the sources list names shadowed ids, and S4 makes the shadow visible as a filter.
3. Removal: a source's own plugins leave Discover; installed ones stay in `plugins.lock.json` and in the Plugins list.
4. A registry never installs anything on its own: one press per plugin, grants shown, signature shown only.

## S3 and S5 as built (2026-12-14)

`plugins.catalog.checkSource` (`contracts.ts`) probes one address through `PluginIndex.probe` (`plugin-index.ts`): it
fetches now, ignores the cache and the retry backoff, caches a copy that parses so the add that follows fetches nothing,
and never caches text that is not a catalog. `plugin.ts` answers `adds` and `shadowed` against the installed plugins and
the sources already read, so the preview is exactly what would appear. The web Add field runs it first: one line
(`team.test: 2 plugins · 2 new · 1 already listed`), then **Add registry**, or **Add anyway** when the address answered
nothing, or **Cancel**; `discover-source-check` is the node a test waits on. The CLI gains `notre plugins catalog
check-source <url>` (`apps/cli/artifacts/plugins-catalog-sources.txt`). A S5 makes the published hash bind: `plugins.install` takes `expectedIntegrity` and refuses a tree that hashes differently before the lockfile changes, `MarketEntry` carries it, Discover forwards it (and `notre plugins discover` names the flag), while a signature stays shown and never enforced.

A known limit: two registries on one host name
cannot be added from the web yet, because the source name defaults to the host and duplicates are refused; the CLI's
`--name` is the way today, and a name field is open in S8.
