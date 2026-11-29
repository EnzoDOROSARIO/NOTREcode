> Status (2026-11-29): **C1–C6 landed, C7 open**. C1 (draft scope), C2 (R2), C4 (tree and Yjs), C6 (runtime and rights): rwpvmmuv, zswrqvxo, wyznzskm, nuqtpvsx, uzumwwnx, mtnmpoou, rvxultky. C3 (artifacts video + `artifacts.release`) and C5 (media, search, pins, links, watch) landed on branch `d1-spaces-c3c5c7`, each with its failing-first test. No C7 proof yet: the web panel and its screenshots are the resume point.

# Spaces: a page tree people and agents edit live, with media on pluggable storage (plan, 2026-11-26)

Base `main@origin` (`ff455c9a`). Planner workspace `/Users/astahmer/dev/maocode-threads/agent-p-spaces` (remove after).

## Progress (2026-11-29)

| Chunk | What | State |
| ----- | ---- | ----- |
| C1 | drafts `owner`/`project`, shared `textDiff` | landed on main |
| C2 | artifacts R2 store (SigV4, options, conformance) | landed on main |
| C3 | artifacts: video signatures + Range on `/artifacts/<id>` | landed on main |
| C3 | artifacts: `artifacts.release {holder, confirm}` | landed on `d1-spaces-c3c5c7` |
| C4 | spaces core plugin (tree, address, text ops, history, checkpoints) | landed on main |
| C5 | spaces: media, search, pins, links, `spaces.watch` | landed on `d1-spaces-c3c5c7` |
| C6 | runtime built-in, exposure groups, members rights | landed on main |
| C7 | web space panel, system test, screenshots, CLI recording | **not started** |

**Resume here:** C7, the web half. Nothing of it exists yet: `apps/web/src/web/plugin-ui.ts` has no `space` panel kind,
there are no `views/space-{body,component,sync}.ts`, no `apps/web/test/spaces.system.test.ts` and no
`apps/cli/artifacts/spaces-session.txt`. Everything it draws already reads as one call: `spaces.get` (tree),
`spaces.page.read` (body, `version`, `rev`, `links`), `spaces.page.history`/`restore`, `spaces.media.put`,
`spaces.search`, `spaces.pin`/`pins`/`unpin`, and `spaces.watch` for the live tree. Do it in the order C7 lists, keep the
panel body a lazy island (the entry budget is 66 000 B gz), and reuse `draft-sync.ts`'s binder instead of copying it. The
one design difference from the plan text: media is **held** by the page (`holder: space:<pageId>`), not pinned, because a
pin outlives the page and nothing would ever release it.

## 1. Goal and measured evidence

Goal: a **space** is a titled tree of Markdown pages, scoped to a thread, a project or the team. People edit a page live
in the web app, agents edit it through tools, and images, video and files are stored as artifacts. Every edit has a
history and can be rewound. A thread can pin pages into its agent's context. Bytes stay on local disk by default, and
Cloudflare R2 is an opt-in storage layer.

What main already has (read in the planner workspace):
1. **CRDT engine**: `plugins/drafts` holds one Yjs doc per draft (`Y.Text` body + title map), a bounded log,
   `drafts.watch` with resume, cursors, a cross-process bus and per-thread guards (members `policy.ts:60-68`). Its log
   is "a resume window, not a history" (README §Storage 1). It has no revisions and no project column. The unique index
   `(thread, purpose) WHERE purpose IS NOT NULL` (`store.ts:64`) means page drafts **cannot** use `purpose`. `maxDrafts`
   (500) counts every row (`store.ts:283`).
2. **Bytes**: `plugins/artifacts` stores content-addressed (`sha256:`) bytes behind the `ArtifactStore` service
   (`blob-store.ts:17`: write/read/remove). A provided layer wins (`plugin.ts:160`). The conformance suite
   (`packages/conformance/src/adapters/artifact-store.ts`) has 6 cases. README Open 2 says "No S3/R2 layer ships yet"
   (gap DP10). The HTTP route serves only png/jpeg/gif/webp/pdf/text inline (`packages/runtime/src/artifacts-mount.ts:17`):
   video downloads. `holder` accepts `^[a-z]+:.+$` (`contracts.ts:104`), but only `runs.prune` releases holds.
3. **Context seam**: `references` adds thread-attached docs with a `finalize` on `instructions.resolve`
   (`plugins/references/src/plugin.ts:110-132`). Pins reuse that pattern without touching agent-loop.
4. **Secrets**: built-ins resolve `secret:ALIAS` with `resolveSecret: ref => secrets.resolve(ref)`
   (`packages/runtime/src/compute-hosted.ts:50`). R2 already hosts releases (`README.md:53`, `release-cli.yml:154`).
   No SigV4 package is installed (the `aws4fetch`/`@distilled` entries in the lockfile are unstorage/alchemy peers).
5. **Web**: the `draft` panel kind is registered in `apps/web/src/web/plugin-ui.ts:13-27`. `views/draft-sync.ts` binds a
   textarea to Yjs (caret held as relative positions, IME-safe). Islands: `islandMount` (`effect-ui/island.ts`), used by
   `usage-body.ts`. System tests script agent tool calls as `{ toolCalls: [{ name: 'goals_create', params }] }`
   (`apps/web/test/goals.system.test.ts:18`).

## 2. Design decisions (the executor does not revisit these)

1. **A page body is a drafts document**, not a second CRDT store. Spaces owns the tree, revisions, pins, links and
   media. Drafts gains an `owner` column: owned drafts are left out of `drafts.list` and `maxDrafts`. It also gains a
   `project` column, so members decides a body edit on the page's scope. Without that column, a viewer could
   `drafts.update` a page and bypass the space's rights.
2. **Markdown in `Y.Text`.** Media is `![alt](artifact:sha256:…)`, and the renderer picks img/video/file from the media
   type. No ProseMirror: agents edit text, the textarea binding exists, and preview uses `apps/web/src/web/markdown.ts`.
3. **Agent text ops are server-side Yjs edits.** Each one reads the state (`drafts.get`), applies the edit to a `Y.Doc`
   and sends the delta (`drafts.update`). Concurrent human typing merges. `write` takes `baseVersion` (drafts `seq`) and
   fails `PageChangedSinceRead` when the page moved. `append` and `patch` need no base. Each `find` in `patch` must
   match exactly once.
4. **Page address**: `page` is a page uuid, or a slug path `<space-slug>/<page-slug>[/<child-slug>…]`. Slugs are
   unique per parent. Agents and scripted tests use paths.
5. **History**: `space_page_revisions` stores the text only. Every agent op and every restore writes one revision. Human
   edits are checkpointed by an `observe` on `drafts.update`, for owned drafts only: a revision when the last one is older
   than `checkpointSeconds` (60) or was written by another author. `maxRevisionsPerPage` (100) is enforced by deleting
   the oldest. **Restore goes forward**: it diffs the current text to the old revision and applies that as a new edit,
   so live editors never desync.
6. **Pins**: `instructions.resolve` gets a `finalize` named `pinned-pages`. When the thread has pins, it adds document
   `maocode:spaces/<thread>`. That document lists each pin's title, path, rev and characters, plus "read with
   `spaces_page_read`". The text is inlined only for `mode: 'inline'` pins, from their **last revision**, so the prefix
   moves only at checkpoints. Inline text is capped at `pinnedInlineChars` (4000) in total.
7. **Storage**: R2 is a new `ArtifactStore` layer (SigV4 built on `effect/crypto` `Mac`/`Digest` and `effect/http`),
   chosen by `artifacts.config.store: 'r2'`. The local filesystem stays the default. Video up to `maxBytes` is served
   inline with HTTP Range from memory. Streaming larger files is out of scope (§8 Q3).
8. **Off by default** (`mao plugins enable spaces`). It adds about 20 tools. It requires the `drafts` and `artifacts`
   plugins. When drafts is off, page ops fail `SpacesDependencyMissing { plugin, hint: 'mao plugins enable drafts' }`,
   while `spaces.list` and `spaces.get` keep working.

## 3. Operations and authz (one exposure each through `exposeTools`, so tool, MCP, `mao spaces …` and palette)

Members decides each op on the **space scope**: a `thread` scope by that thread's rights, a `project` scope by the
project role, a `team` scope by the org role. Guests are not allowed (not added to the guest exposure). Each call resolves
its scope with an internal query, `spaces.scopeOf { spaceId? | page? } → { thread|null, project|null }`, called by
members with `invokeEncoded`, the same way as `threadOfDraft` (`members/src/access.ts:169`). Lookup failure fails closed.

| Op | Kind | Right | Op | Kind | Right |
| --- | --- | --- | --- | --- | --- |
| `spaces.create {title, scope}` | mut | queue (manage for team) | `spaces.page.history {page, limit}` | query | read |
| `spaces.list {scope?}` | query | finalize filters rows | `spaces.page.restore {page, rev}` | mut | queue |
| `spaces.get {space}` (tree, no bodies) | query | read | `spaces.page.remove {page, confirm: true}` | mut destructive | manage |
| `spaces.remove {space, confirm: true}` | mut destructive | manage | `spaces.media.put {page, path\|url\|base64, name, alt?, insert?}` | mut | queue |
| `spaces.page.create {space, title, parent?, text?}` | mut | queue | `spaces.search {query, space?, limit}` | query | finalize filters |
| `spaces.page.read {page, maxChars?}` → text, version, rev, links | query | read | `spaces.pin {thread, page, mode}` / `unpin` / `pins {thread}` | mut/query | queue on both thread and page |
| `spaces.page.write {page, text, baseVersion}` | mut | queue | `spaces.link {page, thread, message?}` (backlinks in `read`) | mut | queue |
| `spaces.page.append {page, text, under?}` | mut | queue | `spaces.watch {space}` (subscription, `Internal` + client group) | sub | read |
| `spaces.page.patch {page, edits[{find, replace}]}` | mut | queue | `spaces.page.move` / `rename` | mut | queue |

The same decision covers the whole family: every `spaces.*` row above, plus `drafts.get|watch|update|cursor` on an owned
draft (decided through the draft's new `project`/`thread`). Known gap, kept as on main: `artifacts.get` by id is not
member-guarded (same as attachments today).

Denial tests (members chunk): (a) a project viewer may `spaces.page.read` but `spaces.page.append` → `OperationDenied`;
(b) the same viewer's `drafts.update` on that page's draft → denied; (c) a non-member of a private thread gets denied
on `spaces.get` of that thread's space; (d) `spaces.list`/`spaces.search` leave out rows the caller cannot read;
(e) `spaces.scopeOf` failing → denied, nothing written.
Fail closed on destroy: `spaces.page.remove` releases the media holds (`artifacts.release`) **before** deleting rows; a
failed release aborts the remove. Test: make release fail (artifacts plugin unloaded mid-test), assert the page and its
draft still exist.

## 4. Chunks (each executor: `node --run agent:workspace -- <name>` in the repo, then `pnpm install --offline --frozen-lockfile`; a new package needs `pnpm install --offline` once)

### C1 — drafts: owner + project columns, shared text diff (exec-1; files: `plugins/drafts/**`, `apps/web/src/web/views/draft-sync.ts`)
1. `plugins/drafts/src/store.ts` migrations: add `003-drafts-owner`:
   `ALTER TABLE draft_documents ADD COLUMN owner TEXT`, `ALTER TABLE draft_documents ADD COLUMN project TEXT`,
   `CREATE INDEX draft_documents_by_owner ON draft_documents (owner)`. In the `list` query, next to `AND purpose IS NULL`
   (L248), add `AND owner IS NULL`. Change the limit count (L283) to `… WHERE owner IS NULL`.
2. `contracts.ts`: `drafts.create` input (≈L204-216) gains `owner: optionalKey(String.check(isPattern(/^[a-z][a-z0-9-]*$/)))`
   and `project: optionalKey(DraftReference)`. `DraftSummary` (≈L72) gains `owner: NullOr(String)` and
   `project: NullOr(DraftReference)`. `toSummary` maps both.
3. New `src/text-diff.ts`: move `textDiff` out of `apps/web/src/web/views/draft-sync.ts` (L31-38) verbatim. Export it as
   `@maocode/drafts/text-diff` in `package.json` exports. Make `draft-sync.ts` import it.
4. Test `plugins/drafts/test/owner.test.ts` (fails before: unknown field `owner`):
   1. an owned draft is not in `drafts.list` and not counted toward `maxDrafts: 1`;
   2. `project` round-trips through `drafts.get`;
   3. two owned drafts with the same thread coexist (no unique-index clash);
   4. `textDiff('abc','aXc')` → `{index:1, remove:1, insert:'X'}`.
   Check: `pnpm exec vitest run plugins/drafts apps/web/test/draft-sync.test.ts --run`, all pass. If that web test file
   does not exist, run only `plugins/drafts`.

### C2 — artifacts: R2 store (exec-2; files: new `plugins/artifacts/src/{sigv4,r2-store}.ts`, `options.ts`, `plugin.ts` L158-167 only, `packages/runtime/src/artifacts-builtin.ts`, `plugins/artifacts/test/r2-store.test.ts`)
1. `sigv4.ts`: `signRequest({ method, url, headers, payloadHash, region: 'auto', service: 's3', accessKeyId, secretAccessKey, now })`
   → signed headers. Build it on `Mac.hmacSha256` and `Digest` (effect/crypto), with no node imports.
   Test against the AWS published vector `get-vanilla` (aws-sig-v4-test-suite, `AKIDEXAMPLE`, 20150830T123600Z,
   us-east-1/service). It fails before: the module is missing.
2. `r2-store.ts`: `r2ArtifactStore({ endpoint, bucket, prefix, credentials: Effect<{accessKeyId, secretAccessKey}> })`
   → `Layer<ArtifactStore>`, `kind: 'r2'`. Object key `<prefix><sha256 hex>`. `write` is PUT with `x-amz-content-sha256`.
   `read` is GET, with 404 → `Option.none`. `remove` is DELETE, with 404 → ok. Map other statuses to `BlobStoreFailure`
   with the status, never the body or the credentials.
3. `options.ts`: `store` literals gain `'r2'`. Add
   `r2: optionalKey(Struct({ accountId, bucket, prefix?: default 'artifacts/', accessKeyId: SecretRef, secretAccessKey: SecretRef }))`,
   where `SecretRef` = pattern `^secret:[A-Za-z0-9_]+$`, as in `compute-hetzner/src/options.ts:5`.
   `plugin.ts`: when `kind === 'r2'`, build the R2 layer. With `r2` missing or no `resolveSecret`, fail setup with
   `ArtifactStorageFailure`, and a hint naming `plugins.builtin.artifacts.config.r2` and `MAOCODE_SECRET_<ALIAS>`.
4. `artifacts-builtin.ts`: pass `resolveSecret: ref => secrets.resolve(ref)` (copy `compute-hosted.ts:45-50`).
5. Tests in `r2-store.test.ts`:
   1. run the conformance suite (`artifactStoreConformance`) against a loopback S3 HTTP server written in the test
      (`makeNodeHttpServer`, a Map of keys, and a check of the SigV4 `Authorization` with the same secret);
   2. a wrong secret gives a 403 that maps to `BlobStoreFailure` with no secret in the message;
   3. `store: 'r2'` without `r2` gives a setup failure with the hint.
   A real-bucket case runs only when `MAOCODE_R2_TEST_BUCKET` is set: register it in `verification/` as periodic, do not
   run it in CI. Check: `pnpm exec vitest run plugins/artifacts --run`.

### C3 — artifacts: video + holds release (exec-2 after C2; files: `sniff.ts`, `contracts.ts`, `plugin.ts` release impl, `packages/runtime/src/artifacts-mount.ts`, tests)
1. `sniff.ts`: MP4 is `ftyp` at offset 4 (→ `video/mp4`). WebM is `1A 45 DF A3` (→ `video/webm`). Do not trust a declared
   `video/*` without its signature (same rule as images).
2. `artifacts-mount.ts:17`: add `video/mp4` and `video/webm` to `inlineTypes`, and `media-src 'self'` to the CSP.
   Support `Range: bytes=a-b` with a 206 and `content-range`, plus a 416 on a bad range. Emit `accept-ranges: bytes`.
3. `artifacts.release {holder, confirm: true}`: a mutation, marked destructive. It releases the holds and deletes what
   nothing else holds, reusing the `runs.prune` around's helper.
4. Tests:
   1. sniff a 12-byte MP4 header;
   2. `packages/runtime/test/artifacts-route.system.test.ts` gets a case where a Range request returns 206 with the
      exact slice;
   3. release deletes an unshared artifact and keeps one another holder holds.
   Check: `pnpm exec vitest run plugins/artifacts packages/runtime/test/artifacts-route.system.test.ts --run`.

### C4 — spaces core plugin (exec-1 after C1 lands; new `plugins/spaces/**` only)
Layout follows `plugins/references` (package.json deps: kernel, mcp, storage-sqlite, drafts, instructions, effect,
yjs `catalog:` or the exact version drafts pins).
1. `src/store.ts`, migration `001-spaces`, with these tables:
   1. `spaces (id, slug UNIQUE, title, scope_kind, scope_ref, created_by, created_at, updated_at)`;
   2. `space_pages (id, space_id, parent_id, slug, title, position, draft_id UNIQUE, text_cache, created_by, created_at, updated_at)`
      with `UNIQUE(space_id, parent_id, slug)`;
   3. `space_page_revisions (page_id, rev, at, author, kind, text, PRIMARY KEY(page_id, rev))`;
   4. `space_pins (thread, page_id, mode, pinned_by, at, PRIMARY KEY(thread, page_id))`;
   5. `space_links (page_id, thread, message, at)`.
2. `src/address.ts` (pure): `slugOf(title)` and `resolvePage(path | uuid)`. Unit tests: unicode, collisions get `-2`,
   a missing segment gives `PageNotFound` with a hint listing the siblings.
3. `src/text-ops.ts` (pure, no Yjs): `append(text, add, under?)`, `patch(text, edits)` (each `find` must occur exactly
   once, else `PatchAnchorFailed {find, matches}`) and `restoreTarget`. Then `src/apply.ts`: draft state + new text →
   Yjs delta through `textDiff` (C1).
4. `src/contracts.ts` + `src/plugin.ts`: the ops of §3 except media, search, pins, links and watch (C5). Each op on a
   page body calls `drafts.create {owner: 'spaces', thread|project}` when the page is created, then
   `drafts.get`/`drafts.update`. Its `observe` on `drafts.update` writes the human checkpoints (§2.5).
5. Tests in `plugins/spaces/test/`, with real drafts + spaces plugins in one kernel and a temp SQLite file:
   1. create a space and a nested page, read it by path;
   2. **a human Yjs client typing while `spaces.page.append` and `patch` run → both texts present and both converge**;
   3. `write` with a stale `baseVersion` → `PageChangedSinceRead`, text unchanged;
   4. `patch` with an ambiguous anchor → `PatchAnchorFailed`, unchanged;
   5. history lists agent and human revisions, and restore yields the old text as a new rev while a live client still
      converges;
   6. `maxRevisionsPerPage: 3` keeps 3;
   7. drafts unloaded → `SpacesDependencyMissing` with the hint;
   8. `spaces.page.remove` without `confirm` is refused by the contract.
   Before: none of these exist (the package is missing). Check: `pnpm exec vitest run plugins/spaces --run`.
6. `plugins/spaces/README.md`: ops table, the config fields with their defaults (`checkpointSeconds` 60,
   `maxRevisionsPerPage` 100, `maxPages` 2000, `pinnedInlineChars` 4000, `maxPageChars` = drafts `maxCharacters`), and
   the provenance (Amp/ChatGPT behavior, nothing ported).

### C5 — spaces: media, search, pins, links, watch (exec-1 after C4; `plugins/spaces/**` only)
1. `spaces.media.put`: call `artifacts.put {…source, name, pinned: true, holder: 'space:<pageId>'}`. With
   `insert: 'append'` (the default), append `![alt](artifact:sha256:…)`. `spaces.page.remove` and `spaces.remove` call
   `artifacts.release {holder:'space:<pageId>', confirm:true}` first, fail closed (§3).
2. `spaces.search`: lower-case LIKE prefilter on `title` + `text_cache`, scored by term hits (title ×3), with a 200-char
   snippet. `text_cache` is refreshed on every revision write.
3. Pins: the `instructions.resolve` finalize (§2.6), copied from `references/src/plugin.ts:110-132`. Test: pin one index
   page and one inline page, then `instructions.resolve` scoped to the thread returns the document. A human edit with no
   checkpoint leaves the document's `hash` unchanged, and a checkpoint changes it.
4. Links: `spaces.link`. `spaces.page.read` returns `links: [{thread, message}]`, and `spaces.pins {thread}` returns the
   thread's pages.
5. `spaces.watch {space}`: a `spaces.changes` events-bus topic (as in `members.changes`). The stream emits
   `Changed {spaceId, pageId?, kind}` on create, move, rename, remove and media. Test: a second kernel on the same file
   sees the change.
Check: `pnpm exec vitest run plugins/spaces --run`.

### C6 — runtime + members wiring (exec-2 after C4; files: `packages/runtime/src/{spaces-builtin.ts,builtins.ts,exposure.ts}`, `packages/runtime/package.json`, `plugins/members/src/{access.ts,policy.ts,plugin.ts}`, tests)
1. `spaces-builtin.ts`, modeled on `drafts-builtin.ts`: `enabledByDefault: false`, and
   `manifest.requires.plugins: ['drafts','artifacts']`. Register it after `draftsBuiltin()` (`builtins.ts:469`), before
   `membersBuiltin()`.
2. `exposure.ts` default client group (after L178): add every `spaces.*` op except `remove`, `page.remove` and
   `scopeOf`. Not in the guest group (L398 block). Add a test that pins the group's spaces entries
   (`packages/runtime/test/guest-exposure.test.ts` style).
3. Members: `Target` (`access.ts:67`) gains `spaceId`, `space` and `page`. Add `scopeOfSpace` (cached, like `threadOfDraft`
   L169-185, decoding only `{thread, project}`). `targetOf` (L221) uses it. `DraftThread` (L88) also decodes an optional
   `project`, used when `thread` is null. In `policy.ts`, `defaultOperationRights` gets the §3 rights. A `finalize`
   filter on `spaces.list` and `spaces.search` works like `threads.list`.
4. Tests `plugins/members/test/spaces.test.ts`: the denial tests (a)-(e) of §3. Before: (a) and (b) pass through
   (allowed), because no rights are mapped.
Check: `pnpm exec vitest run plugins/members packages/runtime/test/builtins.test.ts packages/runtime/test/guest-exposure.test.ts --run`.

### C7 — web: the space panel + live proof (exec-3 after C5 and C6; files: `apps/web/src/web/plugin-ui.ts`, new `apps/web/src/web/views/space-{body,component,sync}.ts`, `apps/web/test/spaces.system.test.ts`, `apps/web/README.md` section)
1. `plugin-ui.ts`: `syncSpaceKind(enabled.includes('spaces'))`, a copy of `syncDraftKind` with `id: 'space'`,
   `instanceKey: params.pageId ?? params.spaceId`, and a lazy body.
2. `space-body.ts`: an `islandMount('SpaceIsland', …)`, as in `usage-body.ts`. `space-component.ts` (Effect UI,
   `@effect/ui-kit` first, YumCSS `css()`, tokens only) holds:
   1. the tree: a list with indent, collapsed into a drawer below 600 px;
   2. the page title;
   3. a textarea bound by `space-sync.ts`, which reuses `draft-sync.ts`'s binder (import its exported bind function, do
      not copy it);
   4. an Edit/Preview toggle, where Preview uses `markdown.ts` and `artifact:` images and video resolve through
      `artifacts.get` → `/artifacts/<id>?token=`;
   5. an attach button calling `spaces.media.put` base64;
   6. a History sheet calling `history`/`restore`.
   The tree refreshes on `spaces.watch`. Touch targets are 44 px. Usable from the keyboard alone (tree with arrows and
   Enter).
3. `spaces.system.test.ts`, modeled on `drafts.system.test.ts`, with `env: { MAOCODE_WEB_ENABLE: 'drafts,spaces' }`:
   1. before the pages open, the kernel creates space `launch` and page `plan` (with `mao spaces create` through the
      session's CLI helper, or `kernel.invoke`);
   2. alice (desktop) and bob (phone 390×844) open `launch/plan` and type at once;
   3. a scripted turn calls `{ toolCalls: [{ name: 'spaces_page_append', params: { page: 'launch/plan', text: 'Agent: risks listed.' } }] }`;
   4. assert that both fields converge with all three pieces and that each caret stays in place;
   5. alice restores rev 1 and both see it.
   Rule "repeated panel instances": also open two `space` panels and collapse the tree in one; the other's tree stays
   open.
   Screenshots go to `apps/web/artifacts/spaces/{desktop-light,desktop-dark,phone}-*.png`. Before: the panel kind does
   not exist (the locator times out). Check:
   `pnpm exec vitest run apps/web/test/spaces.system.test.ts --run`, with `MAOCODE_SCREENSHOTS=1` for the images.
4. CLI evidence (also exec-3): `apps/cli/artifacts/spaces-session.txt`, a recorded session of `mao spaces create`,
   `page create`, `page append`, `page read`, `page history` and `pin`, with a test following
   `apps/cli/test/attachments.test.ts`.

## 5. Do not touch

The other session's files: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md` and
`.agents/skills/real-model-ui-qa`. Do not touch another chunk's files either. The lead owns `plans/`, `VISION.md`,
`COMPARISON.md` and `plans/15-inspiration.md`: rows for Amp Spaces/Artifacts, ChatGPT Space and gap DP10 → done. The
lead also owns `tooling/lint-ratchet/caps.json` and `tooling/knip/caps.json`: lower caps only, never raise them.

## 6. Done criteria (each chunk, then the lead once per batch)

1. The chunk's `Check:` command → all pass. Then `pnpm exec vitest related <changed files> --run` → pass.
2. `node --run typecheck` → 0 errors. `node --run lint` → no new findings (ratchet OK, cycles OK, knip within caps).
   `node --run fmt:check` → clean.
3. Lead, once: `node --run test` → only the known baselines fail (list them separately), plus the C7 screenshots
   reviewed at 390 px.

## 7. Traps

1. Use `node --run`, not `pnpm run`: pnpm 12 `verifyDepsBeforeRun` reinstalls the workspace and every concurrent run
   waits. Pass arguments after `--`.
2. The default test timeout is 2 s. The Yjs import, the system tests and the loopback S3 server need a per-test timeout
   with a reason. A load-induced timeout passes when rerun alone: rerun before debugging.
3. No `node:*` imports, tests included. The S3 stub binds through `makeNodeHttpServer`
   (`packages/transport/src/node-server.ts`).
4. Use `Kernel.invoke` between plugins. Spaces never imports drafts' store, and members never imports spaces (it calls
   `invokeEncoded('spaces.scopeOf')`).
5. Instructions resolve only for a thread with a `workspace.root` (`agent-loop/src/context.ts:39`). A no-workspace
   thread gets no pins: document it, and put it under §8 Q5.
6. The checkpoint `observe` runs on every keystroke: decide due/not-due from an in-memory map before any read. Never
   call `drafts.get` per update.
7. The new package `plugins/spaces` is picked up by the tsconfig and vitest globs. Run `pnpm install --offline` once.
   knip may flag unused exports: do not export what nobody imports.

## 8. Questions for the user (non-blocking; defaults in brackets)

1. On by default once proven, or opt-in? [opt-in: it adds about 20 tools to every agent.]
2. Should team spaces span installations (federation), or be local per installation first? [local first, since
   team-space plan A1 gives a roster.]
3. Video larger than 20 MiB: raise `maxBytes`, or add a streaming store API with presigned R2 URLs? [raise per
   install, streaming later.]
4. Rich editor (ProseMirror + y-prosemirror) later, or Markdown only? [Markdown only.]
5. Should pins also work for threads with no workspace? That needs a new agent-loop prompt seam. [no for v1.]
6. Public read-only page links through share-links? [out of scope, as asked.]

## Lead decisions 2026-11-26 18:10

1. Opt-in (off by default) in v1; revisit default-on after use, possibly with fewer agent tools (read/append/search) on by default.
2. Local per installation first; team-space federation later (after team-space A2).
3. Raise the media size limit per installation now; presigned R2 streaming is a later chunk.
4. Markdown in Y.Text only for v1; a rich editor is CANDIDATE.
5. Pins for threads without a workspace need an agent-loop prompt hook: chunk C8 after C5, not v1.
6. AGENTS.md: follow main@origin (Effect UI islands).
