# Plan: config composition beyond a single `extends` (O1)

Status: `DECIDED` 2026-11-29 — owner ask 11-26 14:28: "config composition beyond a single `extends`: combine A+B, or parts
of A + all of B, like configs with modules". Base `main@origin` at `09f1a595`. Tracker row O1.

## 1. What exists today (measured)

1. `UserProfileFile.extends` is one `ProfileName` (`packages/runtime/src/config.ts:172`), resolved by a single-parent walk
   (`parentsOf`, `packages/runtime/src/user-profiles.ts:170`): one profile, whole-document, no way to name two.
2. Everything a profile contributes is already three things: `config.plugins` (switches, plugin configs, directories,
   `load`), `config.approvals.mode`, and `accounts` (merged across the chain by `declaredIn`). `packs`, `layout`, `theme`
   and `notes` describe the profile itself (`ResolvedProfile.document`), never its parents.
3. The stack is `distribution → installation → profile → project → thread` (`mergeConfig` + `UserProfiles.overlay`), and a
   same-named project copy is stacked under the home copy. `profiles.get` shows `layers`, `chain`, `effective`, `diff`.
4. Decode is strict (`onExcessProperty: 'error'`), so today a document naming two parents is refused as an unknown key with
   no words a person can act on; `version: 2` is refused by the `Schema.Literal(1)` with a raw Schema message.

## 2. Shape (smallest Schema that does both)

```jsonc
{
  "name": "mine",
  "extends": "full",                 // unchanged alias: exactly one profile, all of it (deprecation-free)
  "use": ["full", "web[plugins]"]    // the composition, applied in order; parts in brackets
}
```

```ts
// packages/runtime/src/config.ts
export const UserProfileFile = Schema.Struct({
  // …
  extends: Schema.optionalKey(ProfileName),
  /** Profiles to start from, in order (`"full"`, `"web[plugins,approvals]"`); later entries win. */
  use: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
})
```

1. `extends: "full"` keeps today's meaning, deprecation-free: it is read as `use: ["full"]`. Nothing existing changes.
2. `use: ["full", "web"]` is A+B: each applies whole, later entries win (the document itself always wins last).
3. `use: ["full[plugins]", "strict"]` is parts of A plus all of B: A contributes only `plugins`, so `strict` keeps its own
   approvals (or the installation's) instead of inheriting A's.
4. Parts are the three things a profile contributes: `plugins`, `approvals`, `accounts`. One string per entry keeps the
   JSON Schema an array of strings, so every channel gets a repeated flag (`--use full --use 'web[plugins]'`) for free;
   an unknown part is a named error with a hint (§5), never a raw decode message.
5. Appearance (`layout`, `theme`) and `packs` stay the profile's own fields, as today.
6. `use` and `extends` together is one error, not a precedence rule (§5).
7. A part filter propagates down the subtree: taking `plugins` from A takes only `plugins` from what A extends too.
8. A profile named twice applies once, where it first appears (today's dedupe, kept: the stacked project copy and the home
   copy may both extend `full`).

## 3. Rejected alternatives

1. `extends: ["a", "b"]` (a bare list under the old key): every reader of `document.extends` (row, chain, import,
   export) would take a union, and `extends: "a"` would stop meaning one string. Two optional keys keep the alias exact.
2. An object entry (`{ profile, only }`) or per-key selection (`only: { plugins: { builtin: [...] } }`): more Schema and a
   second resolution engine next to `layer`, for a selection the owner did not ask for; parts map 1:1 onto what `layer`
   already merges.
3. A new `modules:` top-level key with its own document type: a second concept to learn and to version, while `use` is the
   list form of the field that already means "start from another profile".
4. Path/URI includes (`use: "./team.json"`): composition across stores, trust and provenance; not this ask.
5. Loading profiles as plugins: violates "no new kernel concept" — this is config composition.

## 4. Resolved order (unchanged precedence, more entries)

| # | Layer                                         | Contributes                                    |
| - | --------------------------------------------- | ---------------------------------------------- |
| 1 | `distribution.json` default profile           | base switches                                  |
| 2 | installation (`<home>/config.json`)           | switches, `plugins.load`, approval mode        |
| 3 | profile: same-named project copy (base)       | all parts, its own `use` expanded first        |
| 4 | profile: selected document, `use` entries in order | per entry, in listed order, parts-filtered |
| 5 | profile: the selected document itself         | all parts, wins last                           |
| 6 | project (`.maocode/config.json`)              | switches; approval mode may only tighten       |
| 7 | thread                                        | thread-scoped keys                             |

Inside one profile, `use` entries apply left to right (later wins) after their own parents; the document always applies
last. `accounts` merge by name across the contributions that include that part. Nothing in `mergeConfig` changes.

`profiles.get` keeps `layers` (base-first documents), `chain` (nearest first) and `diff` (against the defaults), and gains
`contributions`: one row per document that actually applied, with `profile`, `source`, `file`, `parts` and `order`, so a
person sees what each layer contributed. `profiles.list` rows gain `composition` (the human form, e.g. `full + web[plugins]`).

## 5. Errors (each a named `Schema.TaggedError`, each with a recovery hint)

| Case                                   | Tag                          | Hint (user's words)                                                                       |
| -------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| a `use`/`extends` loop, or depth > 8   | `ProfileCycle`               | remove the entry that closes the loop, naming the path                                    |
| a named profile does not exist         | `ProfileMissing`             | create it, or use one of the available names (`mao profiles list`)                        |
| `format`/`version` not readable here   | `ProfileVersionUnsupported`  | update maocode (`mao upgrade`), or ask the author for a version 1 `mao profiles export`    |
| unknown part, or a part an entry never sets | `ProfileOverlayIncomplete` | name the parts it defines (`plugins`, `approvals`, `accounts`), or drop the brackets |
| `extends` and `use` both set           | `ProfileOverlayIncomplete`   | keep `extends` for one profile, `use` for several                                         |

`UserProfiles.resolve` raises these; the boot folds them into `InvalidConfig` (`config_invalid`, same message and hint);
`profiles.*` surfaces the tag itself, so an agent or the CLI can act on it, except `ProfileMissing`, which the operations
report as their existing `ProfileUnknown` (same message, same hint, plus the available names: one spelling per channel).
No raw JSON edit in any hint.

## 6. Ordered chunks (disjoint files)

1. **Schema + resolver** — `packages/runtime/src/config.ts` (`use`, `ProfileExtendEntry`, envelope decode + version guard),
   `packages/runtime/src/user-profiles.ts` (composition walk, parts, four tagged errors, `describeExtends`),
   `packages/runtime/src/index.ts` (exports). Tests: `plugins/config/test/profiles.test.ts`.
2. **Channels** — `plugins/config/src/profile-contracts.ts` (`ProfileRow.composition`, `ProfileDetail.contributions`,
   `profiles.create --use`, error unions), `plugins/config/src/profiles.ts` (row rendering, get, import via a synthetic
   resolve), `plugins/config/src/profile-exposures.ts` (composition lines). Generated:
   `apps/cli/src/exposed/builtin-operations.gen.ts` through `node --run regen`.
3. **Docs + records** — `plugins/config/README.md` (shape, order, errors), `docs/start/concepts.md` (one clause),
   `plans/09-decisions.md` (row), `VISION.md` (§2 line), `plans/work/README.md` (roadmap row). Version this plan before its
   chunks land (same session).

## 7. Verification

1. Failing first: the composition tests are red on `main@origin` (today's document refuses `use`), green after chunk 1.
2. `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`.
3. `pnpm exec vitest run plugins/config/test/profiles.test.ts apps/cli/test/profiles.test.ts`
   (`apps/cli/test/render-parity.test.ts` in the landing gates).
4. Landing through the queue (`land-one.sh`): typecheck, lint, fmt, regen, map, features, then the tests above.
