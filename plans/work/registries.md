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
| CLI                            | generated from the operations: `notre plugins catalog sources`, `add-source <url> [--name]`, `remove-source <source>`; recording `plugins/plugin-manager/artifacts/plugins-catalog-sources.txt`, test `apps/cli/test/discover.test.ts:140-190`                                                                                                                                                     | ✓                                                                                                                         |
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
5. **The seed lists one release (2026-12-14).** Before that the default registry listed no plugin, so a fresh
   installation's Discover showed exactly the built-ins; it now seeds the plugin-author guide's Scratchpad (see
   §The seed).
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
| S2    | **Landed (M9).** CLI + web: generated `notre plugins catalog sources/add-source/remove-source`, Discover's Catalogs group with rows, state, count, remove and an address field.                                                                                                                                             | `apps/cli/test/discover.test.ts`, `plugins/plugin-manager/artifacts/plugins-catalog-sources.txt`, `discover-index.system.test.ts` | ✓ `4bb6441573` |
| S3    | **Validate before add.** New query `plugins.catalog.checkSource { url }`: fetches the URL now (never a cached copy), answers `{ source, adds: [{id, name}], shadowed: [{id, name}] }` and writes nothing. `addSource` unchanged (permissive, scriptable). Web: Add runs the check, shows one line ("12 plugins · 3 new · 2 shadowed" or the failure with "Add anyway"), then Add persists; Cancel clears. CLI: `notre plugins catalog check-source <url>`. | `plugins/plugin-manager/test/catalog-check.test.ts` (local fixture: valid/down/not-a-catalog/never-echoed form, no config write, cache reuse), `apps/web/test/discover-index.system.test.ts` (preview line, then row), `apps/cli/test/discover.test.ts` + artifact | ✓ |
| S4    | **Filter and group by registry.** Discover gains a `registries` facet: one box per source with its count, `listedBy` decides membership, a "No registry" box for built-ins/local plugins; group by registry joins the Display menu's groupings; the URL carries `registries=team`. Cards keep naming their catalog (≥2 sources). | `discover.effect.test.ts` (facet + grouping; proven red against the previous `discover.ts`), `apps/web/test/discover-index.system.test.ts` (filter to `team`, URL rehydrates, phone sheet) | ✓ |
| S5    | **Binding integrity.** `plugins.install { source, expectedIntegrity? }` refuses a tree whose content hash differs before writing the lockfile; `MarketEntry` gains `integrity`; Discover installs pass it (`installInputOf`), and `notre plugins discover` prints the hash in its next command. Signatures stay shown, never enforced (D12). | `plugins/plugin-manager/test/install-integrity.test.ts` (wrong hash and a changed tree both refused, lockfile untouched; the published hash installs), `discover.effect.test.ts` (the mapping), `catalog-check.test.ts` (entry carries integrity), `apps/cli/test/discover.test.ts` + artifact | ✓ |
| S6    | **Document version 2.** `packs` and `themes` sections, `versions[]`, `requires`, one shared decoder with v1, an unknown version as a source row; docs page in `docs/guide` with the exact shape and a worked `github:` example.                                                                                                                                                              | `catalog-check.test.ts` (v2 release with `path`, a pack listed, an unknown version a row that says `version 1 or 2`), `publish.test.ts` (writes version 2 with `path`, keeps packs), `apps/cli/test/discover.test.ts` + artifact, `docs/guide/registry.md` | ◐ built: `path` + `packs` + v1/v2 + docs; `themes`, `versions[]` and `requires` deferred (no consumer) |
| S7    | **Seed and publish.** `notre plugins publish` writes the release's index entry (`--index <file>`, preview unless `--write`) so a publisher commits their own registry; the seed registry lists the plugin-author guide's own example (its first community-style release); docs name the hosting options.                                                                                                                     | `plugins/plugin-manager/test/publish.test.ts` (entry shape with the content hash and manifest URL, preview writes nothing, added then updated in place, a non-catalog file refused, a remote-less plugin refused), `plugins/plugin-manager/test/install-guide-plugin.test.ts` (the guide example installs from its folder, serves both UI modules, and the checked-in seed pins its source, subdirectory and hash), `plugins/plugin-manager/test/registry-seed-mirror.test.ts` (a local mirror of the seed installs through `plugins.install` with its path and hash, serves its UI, and refuses other bytes — no web boot), `discover.effect.test.ts` (the seeded release is an Install card naming its registry) | ✓ publish and seed landed 2026-12-14 |
| S8    | **Per-source refresh, arrival counts and a source name.** `plugins.catalog.sources { refresh, source? }` refetches one source; a row says "3 new since the last fetch"; Refresh-all stays. The web's Add gains an optional name, so two registries on one host can both be added. | `catalog-sources.test.ts` (hits counted per URL), `discover.effect.test.ts` (named preview) | open |

Order: S3 → S4 (the ask's UX), then S5 (trust), S6/S7 (ecosystem), S8 (polish).

## The seed, and what used to block it (2026-12-14)

The lead asked for the default catalog to list one installable community-style plugin so a fresh installation's
Discover shows the flow. It lists the plugin-author guide's own example, pinned to a commit already on the public
remote:

```json
{ "id": "scratchpad", "version": "1.0.0", "path": "docs/guide/hello-panel",
  "source": "github:astahmer/NOTREcode#33dd4953c8db3424e10cb76dd7a18f4e22810486",
  "integrity": "sha256-1f1da625…d915dfc014" }
```

`plugins publish --index … --write` produced the entry (source, version, hash, manifest URL, path); the source and the
manifest URL were pinned from its release tag to that commit because the repository has no `v1.0.0` tag. The guide
example itself had no manifest and could not run isolated: it now ships `notrecode.plugin.json`, exports the `ui.*`
operations it contributes to as `contracts`, and `ui-host` can serve its `ui/` folder in a permission-limited child.
`plugins/plugin-manager/test/install-guide-plugin.test.ts` installs it and checks the seed entry;
`plugins/plugin-manager/test/registry-seed-mirror.test.ts` installs it from a local mirror of the seed through the same
operations Discover calls, and `discover.effect.test.ts` proves the row. A web system test for the same flow was removed:
another session boot in `apps/web/test` needs a G14 freeze, and the seed is proved at the operation boundary instead.

What is still true: the only first-party package outside the default distribution is `@notrecode/storage-libsql`, which
is a storage library and not a plugin, and nothing is published to npm. A first published optional plugin is what would
add a second seed entry; until then the guide's example is the honest first one.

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
check-source <url>` (`plugins/plugin-manager/artifacts/plugins-catalog-sources.txt`). A S5 makes the published hash bind: `plugins.install` takes `expectedIntegrity` and refuses a tree that hashes differently before the lockfile changes, `MarketEntry` carries it, Discover forwards it (and `notre plugins discover` names the flag), while a signature stays shown and never enforced.

A known limit: two registries on one host name
cannot be added from the web yet, because the source name defaults to the host and duplicates are refused; the CLI's
`--name` is the way today, and a name field is open in S8.
