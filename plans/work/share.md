> Status (2026-11-27): **Landed**. A (read-only share links), B (purge and auto-archive): nyzxwvos, wyqoomyt, npnvrykk.

# Wave 5 plan: share (VISION §5.13 share links, §5.21 auto-settle/archive, §5.19 purge)

Base: `main@origin` (a8685c777bb8). Executors work in `node tooling/agent-workspace/main.ts <name>` workspaces.
Two chunks, disjoint files: **A → flash-1** (share links), **B → flash-2** (purge, then auto-archive; same files, so one
executor, in order). A third executor has nothing disjoint to do.

## 1. Goal and evidence (measured on main@origin, 2026-11-25)

1. §5.13 missing: `grep -rn "passphrase\|shareLink" plugins packages --include=*.ts` → 0 hits outside webmcp/dsh-compat.
   `threads.share` is already taken by members (`packages/runtime/src/members-builtin.ts:9`: per-member sharing), so the
   public link gets its own plugin and op prefix `shareLinks.*`. Port of `~/dev/dshfiles/plugins/@dshfiles/thread-share`
   (MIT, 2532 lines; README = the behavior spec) minus the tunnel (follow-up).
2. §5.19 missing: no thread delete exists (`grep -rn "DELETE FROM threads\|threads.purge" plugins` → 0). Precedent to
   copy: `runs.prune` (`plugins/runs/src/contracts.ts:584`, `confirm: Schema.Literal(true)`).
3. §5.21 missing: no settle state anywhere. Precedent: runs retention loop (`plugins/runs/src/housekeeping.ts:94`,
   test `plugins/runs/test/retention.test.ts` drives it with `TestClock`).
4. HTTP seam: mounts are listed in `packages/runtime/src/profiles.ts:651` and `:706`; `artifacts-mount.ts` is the
   template (route = transport only, logic = an operation invoked with a service invocation). Mounts bypass server
   token auth (`server.ts:105-110`), so the share token is the only credential. No web-app change (`main.ts` is owned
   elsewhere): the page is plain server-rendered HTML.
5. Adopt, not build: `effect/crypto` `Password.layer({ algorithm: Kdf.pbkdf2Sha256 })` (PBKDF2-SHA256, 600k, PHC
   string, `verify` is constant-time) with `Kdf.layerWebCrypto` + `SecureRandom.layerWebCrypto`; `Digest.sha256` for
   token hashes; `redactText` from `@maocode/memory/redaction` (exported, 9 credential shapes + bearer + assignments).

### Decision: auto-archive ON by default (settle 24 h idle, archive 7 days after settling)

Reasons: archive is reversible (`threads.unarchive`) and deletes nothing; cost is one indexed query per hour, no tokens,
no process; the VISION intent is that a long-running installation cleans itself. Guards: never a thread with queued
messages or a run in `queued|running|waitingApproval|waiting|paused`; per-thread/project opt-out through the thread
setting `threads.autoArchive=false`; first sweep 1 min after boot so one-shot CLI commands never pay. Purge is never
automatic. "Finished or rebased" = idle (no write for `settleAfterHours`); an integrated workspace is covered by the
same idle rule (a workspace-jj hook is a follow-up, not this wave). "Settled" is derived (no column, no migration), shown
by `threads.housekeeping`.

## 2. Files NOT to touch (both chunks)

Other session: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`.
Other wave-5 tasks: `plugins/agent-loop/**`, `plugins/runs/**`, `plugins/sessions/**`, `plugins/compositions/**`,
`packages/runtime/src/{exposure.ts,index.ts,runtime-plugin.ts}`, `apps/cli/src/command-table.ts`, `VISION.md` (lead).
**Overlap warning for the lead:** the `delegation` plan also edits `plugins/threads/src/{contracts,store,plugin}.ts`
(and proposes migration id `005-…`, which already exists — it must be `006`). Chunk B adds no migration; land one
after the other and rebase. Shared one-line edits: `packages/runtime/src/builtins.ts`, `packages/runtime/package.json`,
`pnpm-lock.yaml`, `plugins/mcp/src/harness-exposures.ts` (distinct anchors; regenerated files: rerun generators).
Chunk A must not touch `plugins/threads/**`; chunk B must not touch `plugins/share-links/**`, `profiles.ts`.

## 3. Chunk A (flash-1): `plugins/share-links` — read-only public links

New files: `plugins/share-links/{package.json,README.md}`, `src/{contracts,store,page,plugin,index}.ts`,
`test/share-links.test.ts`, `packages/runtime/src/{share-links-builtin,share-links-mount}.ts`,
`packages/runtime/test/share-links-route.system.test.ts`, `apps/cli/test/share-links.test.ts`,
`docs/catalog/share-links.md`. Edits: `packages/runtime/src/builtins.ts` (import + one entry after `artifactsBuiltin(),`
L315), `packages/runtime/src/profiles.ts` (import + append `shareLinksRoute({ kernel: shape })` to both `mounts:` arrays
L651 and L706), `packages/runtime/package.json` (`"@maocode/share-links": "workspace:*"`), `pnpm-lock.yaml` (via
`pnpm install`). Template for layout and tests: `plugins/agent-plan` (package.json deps: kernel, mcp, memory,
storage-sqlite, threads, effect; devDeps `@effect/platform-node`).

A1. `src/contracts.ts` — `ShareLinksOptions` (Schema): `passphraseIterations` (Int 1_000..10_000_000, default
600_000; tests use 1_000), `maxMessages` (Int 1..500, default 200), `maxChars` (default 8_000), `viewsPerMinute`
(default 120), `wrongPassphrasesPer15Minutes` (default 5). `ShareLink` struct (never token or hash): `id, thread, mode
('live'|'snapshot'), include ('text'|'text-and-tool-names'), protected: Boolean, createdBy: {id, kind}, createdAt,
expiresAt: NullOr, revokedAt: NullOr, views: Int, lastViewedAt: NullOr`. `ShareLinksFailure` TaggedError
`{reason: 'not-found'|'forbidden'|'invalid'|'storage', message, hint}`. Operations:
1. `shareLinks.create` mutation `{thread, mode?='live', include?='text', passphrase?: String 8..256, expiresInHours?:
   Int 1..8760}` → `{share, token, path}`; description ends "The link is shown once. Runs only when the user asked."
2. `shareLinks.list` query `{thread?, includeInactive?}` → `Array<ShareLink>`.
3. `shareLinks.revoke` mutation `{id, confirm: Schema.Literal(true)}` → `ShareLink`; "Turns the link off at once for
   every viewer and deletes its snapshot; cannot be undone (create a new link). Runs only when the user asked."
4. `shareLinks.open` mutation (route seam) `{token, client: String, passphrase?, grant?, refresh?: Boolean}` →
   `{status: 200|303|401|404|429, html, grant: NullOr(String), grantMaxAgeSeconds: Int, retryAfterSeconds: NullOr(Int)}`;
   "Runs only when a viewer opens a share link (the /share/ route)."
A2. `src/store.ts` — migration `001-share-links`: table `share_links(id PK, token_hash TEXT UNIQUE NOT NULL, thread_id,
mode, include, passphrase_hash NULL, created_by TEXT json, created_at, expires_at NULL, revoked_at NULL, views INT
DEFAULT 0, last_viewed_at NULL, snapshot TEXT NULL)`. Methods: insert, byTokenHash, list({thread, includeInactive,
now}), revoke({id, at}) (sets revoked_at, snapshot = NULL), countView({id, at}). Copy `plugins/agent-plan/src/store.ts`.
A3. `src/page.ts` — pure functions, unit-tested: `project(messages, include)` keeps only `Text` parts (and for
`text-and-tool-names` one line `used tool <name>` per ToolCall); never ToolCall input, ToolResult, AttachmentRef,
Extension. `redact(text)` = `redactText(text).text` then `/(\/Users|\/home)\/[^/\s]+/g → '~'`. Clip each message to
`maxChars`. `render({title, entries, live, token, needPassphrase, error})` returns a full HTML document: every
interpolated string through `escapeHtml` (`& < > " '`); inline `<style>` only; no `<script>`; live pages add
`<meta http-equiv="refresh" content="30; url=/share/<token>?refresh=1">`; passphrase page is a `<form method="post">`
with `<input type="password" name="passphrase" autocomplete="off">`. One 404 page for unknown/expired/revoked ("This
link is not available. Ask the person who shared it for a new link.").
A4. `src/plugin.ts` — `shareLinksPlugin(options)`; setup: decode options, `migrate`, build `Password` layer
(`Kdf.pbkdf2({ hash: Digest.sha256, iterations })`). In-memory, bounded (evict oldest past 10_000 keys): `grants:
Map<grant, {shareId, expiresAt}>`, `views: Map<client, number[]>`, `misses: Map<shareId, number[]>`; time from `Clock`.
1. create: `yield* kernel.invoke(threadsGet, {thread})` under the caller (members guards apply); token =
   `msl_` + base64url(32 random bytes); store sha256 hex; snapshot mode stores `JSON.stringify(projected+redacted
   entries)` of the latest `maxMessages` (`messagesList {order:'desc', limit}` then reverse). Returns `path:
   '/share/' + token`.
2. open order: client over `viewsPerMinute` → 429; row missing/revoked/expired → 404; protected and no valid grant:
   no passphrase → 401 form; share over `wrongPassphrasesPer15Minutes` → 429 + `retryAfterSeconds`; wrong → 401 form
   with error, record miss; right → new grant (32 random bytes), status 303, `grantMaxAgeSeconds = min(12h,
   expiresAt-now)`. 200: live reads messages now with invocation `{participant: createdBy, scope:{thread},
   correlationId:'share:'+id}` (creator lost access → 404); snapshot renders stored entries. `countView` unless
   `refresh`.
3. exposures via `exposeTools` (see `plugins/agent-plan/src/plugin.ts:12`): create (render `{path}` + `shown once`),
   list (Table), revoke (`destructive: true`), open `_tag: 'Internal'` with reason "the /share/ route's seam; the
   token is the credential".
4. One span per open: `share-link open` with `{shareId, status}` only, never the token.
A5. `packages/runtime/src/share-links-mount.ts` — copy `artifacts-mount.ts`. Prefix `/share/`. GET and POST only (else
405). Token = path segment; `refresh` from query; `grant` from `request.cookies['mao_share']`; POST body via
`HttpServerRequest.schemaBodyUrlParams(Schema.Struct({ passphrase: Schema.String }))`; client =
`Option.getOrElse(request.remoteAddress, () => 'unknown')`. Response: `HttpServerResponse.html` / `text` with headers
`content-security-policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'`,
`x-robots-tag: noindex, nofollow, noarchive, nosnippet`, `cache-control: no-store`, `referrer-policy: no-referrer`,
`x-frame-options: DENY`, `x-content-type-options: nosniff`; 303 → `location: /share/<token>` + `set-cookie mao_share=
<grant>; HttpOnly; SameSite=Strict; Path=/share/<token>; Max-Age=<n>` (+`; Secure` when `request.protocol ===
'https'`); 429 → `retry-after`. Plugin not loaded (`ResolutionError`) → the same 404 page.
A6. `share-links-builtin.ts` — copy `members-builtin.ts` shape: `enabledByDefault: false` (publishing a thread is
opt-in), `config: ShareLinksOptions`, manifest `requires: {plugins: ['threads']}`, operations `['shareLinks.*']`.
A7. Tests (write first, see them fail with "Cannot find module '../src/index.ts'" / 404 before the code):
1. `plugins/share-links/test/share-links.test.ts` (`makeKernel([threadsPlugin, shareLinksPlugin({passphraseIterations:
   1_000})])`, `database` layer as in `plugins/threads/test/harness.ts`): (a) live link renders the new message after
   it is sent; (b) snapshot does not; (c) a message holding `[REDACTED TOKEN FIXTURE]` and `/Users/alex/x` renders
   `[REDACTED:api-key]` and `~/x`; a ToolResult `{"secret":"zzz-output"}` never appears; `<script>` title is escaped;
   (d) revoke → next open 404 and `list` shows `revokedAt`; (e) `expiresInHours: 1` + `TestClock.adjust('61 minutes')`
   → 404; (f) passphrase: no grant 401, wrong 401, right 303 + grant, grant → 200; 6th wrong within 15 min → 429; (g)
   `views` counts opens, not `refresh` opens; (h) `list` output JSON never contains the token; (i) revoke without
   `confirm` → `InvalidInput`.
2. `packages/runtime/test/share-links-route.system.test.ts` — copy `artifacts-route.system.test.ts`; enable the builtin
   in the installation file (`plugins: { builtin: { 'share-links': { enabled: true } } }`, check the key shape in
   `packages/runtime/test/builtins.test.ts`); fetch `/share/<token>` → 200, CSP header present, body has no `<script`;
   revoke → 404; unknown token → 404 with the same body.
3. `apps/cli/test/share-links.test.ts` — copy `apps/cli/test/dsh-ports.test.ts`: `plugins enable share-links`,
   `threads new`, `share-links create <thread>`, `share-links list`, `share-links revoke <id> --yes`; record with
   `MAOCODE_SCREENSHOTS=1` to `apps/cli/artifacts/share-links-*.txt`. Read the generated command names from
   `mao share-links --help` first.
A8. Docs: `plugins/share-links/README.md` (what is shared, redaction limits "best effort: review before sharing",
headers, rate limits, grants live in memory, no tunnel yet), `docs/catalog/share-links.md` (front matter like
`docs/catalog/agent-plan.md`, recordings from A7.3).

## 4. Chunk B (flash-2): `threads.purgeable` + `threads.purge`, then auto-archive

Files: `plugins/threads/src/{contracts,store,plugin}.ts`, new `plugins/threads/src/housekeeping.ts`, new
`plugins/threads/test/{purge,housekeeping}.test.ts`, `plugins/threads/README.md`, `plugins/mcp/src/harness-exposures.ts`
(entries after `threads.unarchive`, L72-77), `packages/runtime/src/builtins.ts` (threads entry L217-225 only),
`docs/catalog/threads.md` (key settings).

B1. Contracts (`contracts.ts`, after `threadsUnarchive` L368; add all three to `operations` L485-506):
1. `threads.purgeable` query `{olderThanDays?: Int≥0 (default 30), project?, limit?: Int 1..200 (default 200)}` →
   `{threads: Array<{thread: Thread, messages: Int}>, more: Boolean}`: archived threads whose `archivedAt` ≤ now −
   days, oldest first. "Read-only; the preview `threads.purge` takes ids from."
2. `threads.purge` mutation `{threads: Array<String> 1..200, confirm: Schema.Literal(true)}` → `{purged: Array<String>,
   skipped: Array<{thread, reason: Literals(['not-found','not-archived'])}>}`; "Deletes archived threads for good: their
   messages, queue, search entries and lineage links. A thread unarchived since the preview is skipped. Runs, workspaces,
   artifacts and memory notes that name it stay. Cannot be undone: requires `confirm: true` and runs only when the user
   asked."
3. `threads.housekeeping` query `{project?}` → `{enabled, settleAfterHours, archiveAfterDays, threads: Array<{thread,
   settledAt: Millis, archivesAt: Millis, kept: NullOr(Literals(['queued','run','setting']))}>}`. "Read-only."
B2. `store.ts`: `purge(thread)` in `sql.withTransaction`: `DELETE FROM message_queue WHERE thread_id`, FTS
(`threads_search_fts` only when `fullTextSearch`), `thread_search_entries`, `thread_links WHERE thread_id = ? OR
parent_thread = ?`, `messages`, `threads WHERE id = ? AND archived_at IS NOT NULL RETURNING id` (empty → skipped);
`archivedBefore({before, project, limit})`; `idleSince({before, project})` (non-archived, `updated_at <= before`, uses
`threads_by_update`); `hasQueued(thread)`.
B3. `plugin.ts`: impls for the three ops; purge runs under `live.writes`, publishes nothing new (thread already left
every non-archived watch). Span `threads purge` with `{purged, skipped}` counts.
B4. `housekeeping.ts` + `ThreadsOptions.housekeeping?: {settleAfter: Duration, archiveAfter: Duration, sweepEvery:
Duration, keep: (thread: string) => Effect<boolean>}`. Absent → no fiber (bare `threadsPlugin` unchanged, so every
existing test is unaffected). Loop: `sleep(1 minute)` then forever(sweep, sleep(sweepEvery)), `withInvocation({
participant: {id: 'threads:housekeeping', kind: 'service'}, scope: {}, correlationId: 'threads:housekeeping'})`,
`Effect.forkScoped` in setup (copy `plugins/runs/src/housekeeping.ts:94`). Sweep: candidates = `idleSince(now −
settleAfter − archiveAfter)`; skip if `hasQueued`, if `keep(thread)` is true, or if `runs.list` (by id via
`kernel.invokeEncoded('runs.list', {threadId, states: [...live]})`, only when `kernel.operation('runs.list')` exists)
returns any; else `kernel.invoke(threadsArchive, {thread})`. Errors logged with a hint, never fail the loop.
B5. `builtins.ts` threads entry: replace `NoConfig` with `ThreadsConfig = Schema.Struct({ autoArchive:
optionalKey(Boolean) /* default true */, settleAfterHours: optionalKey(Int 1..8760) /* 24 */, archiveAfterDays:
optionalKey(Int 1..3650) /* 7 */, sweepEveryMinutes: optionalKey(Int 1..1440) /* 60 */ })`, `threadSettings:
['autoArchive']`; load passes `housekeeping` unless `autoArchive === false`, with `keep: thread => resolveSetting({key:
'threads.autoArchive', threadId: thread, schema: Schema.Boolean}).pipe(Effect.map(o => Option.getOrElse(o, () =>
true) === false))` (import from `./config-resolve.ts`, as `reviews-builtin.ts:26` does). Keep `NoConfig` if still used.
B6. Exposures (`harness-exposures.ts` after L77): purgeable (Text `{thread.id}\t{thread.archivedAt|time}\t{messages}
msg\t{thread.title}`, empty "nothing archived long enough; archive first with mao threads archive"), purge (`cli:
{capabilities: [], positional: ['threads']}`, Text `purged {purged|count}[[, skipped {skipped|count}]]`), housekeeping
(Text per thread `{thread.id}\tarchives {archivesAt|time}[[\tkept: {kept}]]\t{thread.title}`). Check filters exist:
`grep -n "|count\||time" plugins/mcp/src/harness-exposures.ts | head`.
B7. Tests (write first; before the code they fail with "operation threads.purge not found" / no archive event):
1. `purge.test.ts`: archive A, keep B live, `TestClock.adjust('31 days')`; `purgeable` lists A only; `purge {threads:
   [A,B], confirm:true}` → purged [A], skipped B `not-archived`; `threadsGet A` → `ThreadNotFound`; `threadsSearch` no
   longer hits A's text; B's messages intact; a child linked to A (`threadsLink`) still loads; missing `confirm` →
   `InvalidInput`.
2. `housekeeping.test.ts` (it.effect, TestClock; observe `threadsArchive` into a `Queue` like
   `plugins/runs/test/retention.test.ts:23`): `makeThreadsPlugin({housekeeping: {settleAfter: '1 day', archiveAfter:
   '7 days', sweepEvery: '1 hour', keep: t => Effect.succeed(t === kept.id)}})`; idle thread archived after 8 days +1
   min, not at 7 days; thread with a queued message (`sendQueued`) and the `kept` thread never; a message on day 5
   resets the clock; `threads.housekeeping` shows the settled thread with `archivesAt` and `kept: 'setting'`.
3. `packages/runtime/test/builtins.test.ts`: one `it` that `threads` decodes `{autoArchive: false}` and rejects
   `{autoArchive: 'no'}` (find the existing decode-test pattern there first).

## 5. Done criteria (each executor, in its own workspace)

1. `pnpm exec vitest run plugins/share-links/test packages/runtime/test/share-links-route.system.test.ts
   apps/cli/test/share-links.test.ts` (A) / `pnpm exec vitest run plugins/threads/test
   packages/runtime/test/builtins.test.ts` (B) → all pass.
2. `node --run audit -- plugins/share-links` (A) / `node --run audit -- plugins/threads` (B) → no error for the new
   ops (writes-say-when, destructive-confirm, classified exposure).
3. `node --run sdk:gen && node --run docs:build` → then `pnpm exec vitest run packages/sdk/test/codegen.test.ts` and
   `node --run docs:check` pass; commit the regenerated files.
4. `pnpm run typecheck`, `pnpm run lint` (ratchet: fix findings, never raise caps), `pnpm run fmt` → clean.
5. `pnpm run test:unit` once at the end; report failures that also fail on `main@origin` separately.
6. Report `Verified: <cmd> → <result>` and `Unverified:` (A: phone/desktop screenshots of the share page → add a row to
   `plans/17-verification-debt.md` if not captured).

## 6. Traps

1. `node --run <script>`, never `pnpm run` in loops; arguments only after `--`.
2. Default test timeout 2 s: PBKDF2 at 600k ≈ 100+ ms per hash; tests pass `passphraseIterations: 1_000`.
   Load-induced timeout → rerun the file alone before debugging.
3. `it.effect` uses `TestClock` (time does not move by itself); `it.live` uses real time. No `sleep` in tests.
4. No `node:*` imports (oxlint + `packages/transport/test/no-node-imports.test.ts`); `crypto.getRandomValues` /
   `effect/crypto` only.
5. A new workspace package needs `pnpm install` in the executor workspace before tests resolve `@maocode/share-links`.
6. Never print the share token in logs, spans or `list`; tests assert it.
7. Generated files (`packages/sdk/src/**` registry, `docs/reference/**`) will conflict between A and B: the lead
   reruns `node --run sdk:gen && node --run docs:build` after integrating both.
8. `threads.archive` bumps `updated_at` (`store.ts:439-444`): use `archivedAt` for purge age, `updatedAt` for idleness.

## 7. Follow-ups (not this wave)

1. Publishing through a tunnel (cloudflared / Tailscale Funnel) as in dshfiles; a members admit guard so only thread
   owners create public links; workspace-jj `workspaces.integrate` marking a thread settled at once; web UI chips
   (settled, share dialog) once `main.ts` is free; observers that purge runs/artifacts/notes of a purged thread.
