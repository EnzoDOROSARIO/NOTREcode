# Worklog: migrating `@dshfiles/prompt-stash` to `@notrecode/prompt-stash`

This is the migration this skill was written from. It is the concrete example to copy: source inventory, target shape,
deltas, and what the skill did not cover at the time (now folded into `SKILL.md`).

- Source: `~/dev/dshfiles/plugins/@dshfiles/prompt-stash`, package `@dshfiles/prompt-stash@0.1.0`, license MIT (no
  `LICENSE` file in that package; the repository carries the license for its packages).
- Target: `plugins/prompt-stash/`, package `@notrecode/prompt-stash`.
- Date: 2026-11-24. notrecode kernel at `packages/kernel`, Effect 4.1.5, Foldkit not involved in this migration.

## Why this plugin

Four candidates were read (`turn-summary`, `btw`, `prompt-stash`, `goal-tool`, plus `schedule` for the native-fork case):

| Candidate      | Host half                                                                                | Maps to operations?                                                                                | Verdict                    |
| -------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------- |
| `prompt-stash` | durable shared prompt library + prompt-history read                                      | Yes: `state`/`save`/`remove` are a query + two mutations with revision CAS, bounds, storage        | **chosen**                 |
| `turn-summary` | session projection (`ctx.inject(['sessionProjections'])`) + a pure fold over turn events | Mostly: the fold is a query; the projection registry has no seam, and the payoff is a React footer | deferred                   |
| `btw`          | client machine + `sessions.fork`/rename/archive ports (Host behavior lives in DSH)       | Needs a `threads.fork` operation notrecode does not have                                           | deferred to that operation |
| `goal-tool`    | native fork of DSH's goal tools + an authority delta                                     | It is a fork of `@deepseek-ai/dsh-tool-goal`; porting the delta belongs with the goal operations   | not a first migration      |
| `schedule`     | native client fork (one catalog-revision gate)                                           | UI only; proves the fork-policy lesson, not the operation mapping                                  | not applicable             |

`prompt-stash` was small (Host half ≈ 300 lines), self-contained, persistent, tested upstream (store CAS, limits,
conflict, monotone revision) and had clear client-owned state to re-own.

## Source inventory (Host half only)

| File                                                                                                          | What it did                                                                                                                                                                                                                                                | Ported to                                                                                            |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `src/library.ts`                                                                                              | `SavedPrompt`/`PromptLibraryStore` Schemas, limits (`MAX_PROMPTS=50`, `MAX_PROMPT_TITLE_LENGTH=100`, `MAX_PROMPT_TEXT_LENGTH=20_000`, `MAX_LIBRARY_CHARACTERS=450_000`), `defaultTitle`, order, `writeIfCurrent`/`removeIfCurrent` CAS, legacy drafts read | `src/contracts.ts` (Schemas/limits/errors), `src/library.ts` (labels, order, CAS outcome, bounds)    |
| `src/store.ts`                                                                                                | `defineDomain` table, `PromptStash` service, in-memory `Ref` + `withWriteLock`, monotone revision                                                                                                                                                          | `src/store.ts` (SQLite migration + typed rows), `src/library.ts` (`Ref` + `Semaphore` + transaction) |
| `src/library-api.ts`                                                                                          | four Host API methods (`state`, `save`, `remove`, `history`) and their Schemas                                                                                                                                                                             | `src/contracts.ts` (`prompts.list/save/remove`); `history` not migrated                              |
| `src/settings.ts`                                                                                             | `promptHistory`, `historyRetention`, `historyMaxChars` (Schemastery, live)                                                                                                                                                                                 | not migrated (they configure history); library bounds became `PromptStashOptions`                    |
| `src/host.ts`                                                                                                 | dshx wiring: inject storage domain, settings, API bindings, prompt-history service                                                                                                                                                                         | `src/plugin.ts`                                                                                      |
| `src/prompt-search.ts`                                                                                        | cmdk subsequence matcher for saved prompts                                                                                                                                                                                                                 | `src/search.ts`, used by `prompts.list`                                                              |
| `src/prompt-history.ts`                                                                                       | reads `@dshfiles/session-search`'s index                                                                                                                                                                                                                   | not migrated (another plugin's data)                                                                 |
| `src/library.test.ts`                                                                                         | default title, malformed store, duplicate ids, CAS conflict, legacy drafts                                                                                                                                                                                 | ported + extended in `test/prompt-stash.test.ts`                                                     |
| `src/store.test.ts`                                                                                           | `it.effect` + `TestClock`, save/order/revision, conflict, limit, delete CAS, tie-break                                                                                                                                                                     | ported (same scenarios, real SQLite)                                                                 |
| client files (`client-entry.tsx`, `library-client.ts`, `prompt-library-machine.ts`, dialogs, draft retention) | React composer UI, local-library fallback and migration machine                                                                                                                                                                                            | not migrated; operations are the whole data path a Foldkit Bundle will need                          |

## Target shape

| Operation        | Kind     | Input                                                                                                              | Output                                                                 | Error                                        |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------- |
| `prompts.list`   | query    | `{ search?: string ≤512, limit?: 1..50 }`                                                                          | `PromptLibrary { revision, prompts: SavedPrompt[] }`                   | `PromptStorageFailure`                       |
| `prompts.save`   | mutation | `{ id?, title?≤100, text 1..20000, expectedRevision: uuid \| null }`, `id` required when `expectedRevision` is set | `PromptMutation { kind: applied\|conflict\|limit, revision, prompts }` | `PromptInputInvalid \| PromptStorageFailure` |
| `prompts.remove` | mutation | `{ id: uuid, expectedRevision: uuid }`                                                                             | `PromptMutation`                                                       | `PromptStorageFailure`                       |

Tables (`001-prompt-stash-library`): `prompt_stash_prompts (id PK, revision, title, text, updated_at)` +
`prompt_stash_prompts_by_updated`, and `prompt_stash_library (id=1, revision)`.

Config: `PromptStashOptions { maxPrompts?: 1..1000, maxLibraryCharacters?: 1000..10_000_000 }`, defaults 50 and 450 000.

## Decisions and deltas from upstream

1. **Operations replace the API methods.** `state` → `prompts.list` (search folded in), `save`/`remove` →
   `prompts.save`/`prompts.remove`. The client's cmdk matcher moved into the operation so the CLI and agents search like
   the composer did.
2. **The operation owns identity and time.** The dshx client minted prompt ids, per-prompt revisions and `updatedAt`.
   In notrecode the plugin mints `id` (when omitted), a fresh `revision` per applied write, and `updatedAt` from
   `Clock.currentTimeMillis`; a caller passes only `expectedRevision`. This is what makes the operation usable by agents
   and safe behind a transport.
3. **The library revision is persisted.** Upstream derived it from the stored edits and the process start time, so a
   restart could serve a revision below one a reader already saw (several writes in one millisecond). The port stores it
   in `prompt_stash_library` and starts at `max(stored revision, newest stored edit, now)`; restart is tested with a wall
   clock that went backwards.
4. **Bounds are outcomes.** A full library or an over-large write returns `kind: 'limit'` with the current library and
   changes nothing (upstream did the same for the count; the character check existed only when serializing the whole JSON
   store, so it moved into the save path).
5. **Contract violations are typed.** `PromptInputInvalid` (message + hint naming the limits) for a direct call that
   breaks the title/body contract; over the wire the same input is rejected earlier by the kernel as `InvalidInput`
   (`invokeEncoded` decodes the input Schema).
6. **An update keeps its title.** Omitting `title` on a create derives it from the first line; omitting it on an update
   keeps the stored title (upstream clients always sent the whole record, so no behavior existed to copy).
7. **The stale-revision outcomes stay domain data, not errors.** `conflict` and `limit` return the current library; only
   storage failures are typed errors. This preserves the dshx client contract and keeps the UI's recovery simple.
8. **Storage is a plugin-owned table, not a domain service.** `defineDomain`/`StorageDomain` disappear; the migration and
   the rows belong to this plugin, so a Bun or Durable Object entry point can load it unchanged.
9. **Not migrated**: prompt history (another plugin's index), live settings (no live settings provider in NOTREcode),
   the React client and its local-library migration, and the `prompt_history_search` tool.

## What was missing from the skill (found here, now added)

1. **No worked example.** This file.
2. **No rule for client-owned server state.** Symptom: the ported contract still had the client mint `revision`/`updatedAt`,
   which made `expectedRevision` meaningless behind a transport. Rule added: the operation owns ids/revisions/time unless
   the upstream wire contract forces otherwise; if a monotone revision matters across restarts, persist it.
3. **No test-layer guidance.** Symptom: `makeKernel(...).pipe(Effect.provide(node({ filename })))` closed the SQL client
   when that effect returned, and the first `prompts.save` failed with `PromptStorageFailure` whose cause was
   `Error: database is not open`. Rule added: provide the DB layer for the whole test, or `Layer.build` +
   `Effect.provideContext` for a second connection that must outlive kernel creation.
4. **No scoping rule for a temp DB file.** `makeTempDirectoryScoped` inside a `tmp` helper that provides `NodeServices.layer`
   locally removes the directory too early; wrap the test body in `Effect.scoped` and keep the platform layer around the
   whole effect.
5. **No config-vs-builtin distinction.** The plugin decodes its options Schema in `setup`; exposing them as installation
   config is a separate `builtin({ id, config, plugins })` entry in `packages/runtime/src/builtins.ts`, deliberately not
   part of the package.
6. **No mapping for `SessionProjection`/Conversation Definitions or `sessions.fork`.** Recorded as target states
   (`turn-summary` → a query fold over messages; `btw` → a new `threads.fork` operation).
7. **No rule for tool names.** dshx `method({ tool: { name } })` names are not preserved: the agent-loop derives
   `prompts_save` from the operation id.
8. **No error-vs-outcome rule.** `conflict`/`limit` are outcomes; `PromptInputInvalid`/`PromptStorageFailure` are errors
   with recovery hints.
9. **No guidance on the subsequence matcher in tests.** A random prompt id can contain the searched characters; pin ids
   in tests (`validUuid(n)`), or the match set varies run to run.
10. **Provenance gap.** The upstream package has no `LICENSE` file; the README names the package, version and repository
    license instead, and future ports should ask upstream for the file.

## Commands and results

```sh
pnpm exec vitest run plugins/prompt-stash   # 10 tests passed, run 3× during the migration
pnpm run typecheck                          # tsrs --noEmit --fast: 0 errors
pnpm exec oxlint plugins/prompt-stash       # 0 warnings, 0 errors (antislop included)
pnpm exec oxfmt --check plugins/prompt-stash --config .oxfmtrc.json
```

The first green test run needed three fixes that the skill now warns about: the SQL client closed by `Effect.provide`
("database is not open"), a search assertion that assumed string containment while the matcher is a subsequence, and
`antislop/no-export-bag` on a module exporting four helpers (fixed by keeping only `makeLibrary` exported from
`library.ts` and moving the label/order assertions into kernel-level tests).

## Follow-ups (not part of this migration)

1. A `builtin` entry in `packages/runtime/src/builtins.ts` and a `plugins.builtin.prompt-stash.config` schema.
2. A Foldkit Bundle for the composer's Prompts menu (composer tool + saved-prompt dialog), calling the three operations.
3. `prompts.history` as a query owned by whatever indexes sent prompts (the threads/messages store), not by this plugin.
4. `threads.fork` for `btw`, and an operation for the turn footer (`turn-summary`) if that capability is ported.
