> Status (2026-11-27): **Partly landed**. Remote paths for config/usage/decisions/ops/federation and trust/review/inbox/MCP/memory/sessions/wake: rnyyxpmu, zpswxxkk; chat later in kpssxzsq.

# remote-cmds — every hand-written `mao` command reaches a server (VISION §10.5)

Base `main@origin` = `08a6daa7`. NOTE: the lead's working copy (`thread-410c9f`) is 62 commits BEHIND main@origin (it has no
`apps/cli/test/remote-coverage.test.ts`): read only your own agent workspace (`node tooling/agent-workspace/main.ts <name>`,
→ `/Users/astahmer/dev/maocode-threads/agent-<name>`). Read AGENTS.md + PRINCIPLES.md first. `node --run <script>`, never
`pnpm run`. Default test timeout 2 s: every test here boots CLIs and sets `120_000` with a `// reason` comment.

## 1. Goal and evidence (measured 2026-11-26 on 08a6daa7)

1. `apps/cli/test/remote-coverage.test.ts:18-107` pins **88** hand-written commands with `target.kind !== 'local'` and no
   `remote` field (`apps/cli/src/command-table.ts:43`). Measured: a script filtering `commandTable` the same way → `gaps 88`;
   only `fleet enroll|workers`, `compute *` (5), `tests run` have `{ via: 'url' }`; 9 have `localOnly`.
2. Generated commands already take `--remote` / `--remote-url` (`apps/cli/src/exposed/commands.ts:101-106`, call path
   `exposed/call.ts:158-253` → `remote.ts invokeServer` = `POST /invoke/<id>`). Deleting a hand-written command whose
   operation has an exposure entry makes the generator emit it at `cli.path` (plan.ts `handWritten`), with `--remote`.
3. Hand-written remote precedent: `apps/cli/src/commands/compute.ts:39-87` (`serverTarget` + `invokeServer` + exposure render).
4. Streams have no HTTP route (`packages/transport/src/server.ts:488` only `/invoke/`); remote streams need the WebSocket
   client (`packages/transport/src/client.ts:190 connect`, `encodedOperation(id,'stream')` L165; TUI usage
   `apps/tui/src/main.ts:36` via `@maocode/sdk/client`).
5. A server serves only `server.expose` (default `@default` = `packages/runtime/src/exposure.ts clientOperations`; `@admin`
   adds plugin/config writes). Not in any group: `workspaces.*`, `checkpoints.rewind`, `processes.start|logs`, `config.get|
   unset|diff|search|schema|export|import`, `memory.note`, `threads.import`, `capabilities.*`, `installation.info`,
   `mcp.servers.add`, `triggers.remove`, `plugins.permissions`. Tests set `server.expose` explicitly (see
   `apps/cli/test/remote-generated.test.ts:20-27`); widening defaults is a lead decision (FEEDBACK 1).

## 2. Classification (88 = 47 + 38 + 3)

**G1 — become generated commands (47)**: exposure entry gets `cli` + `render`; hand-written row/handler deleted.
`usage`, `usage report`, `decisions`, `ops explain`, `federation id`, `config get|unset|diff|search|schema` (B1);
`threads new|messages|remote list`, `workspaces create|integrate|remove|recipe`, `checkpoints rewind`, `processes start`,
`tools` (B2); `budgets`, `budgets status|list|show|remove|override`, `review list`, `envelopes create|list`, `skills show`,
`triggers remove` (B3); `plugins history|revert|list|info|permissions|remove|sync|configure|onboarding`, `packs list|remove|
export` (B4); `devices list|revoke|self`, `relay status` (B5).

**G2 — keep hand-written, add `--remote/--remote-url` (38)** (multi-op, local file/stdin/terminal step, flag spelling the
generator cannot express, or streaming): `status`, `ops run`, `tool`, `threads send|show|steer|interrupt|digest|import`
(B6a); streams `threads tail`, `runs watch`, `drafts watch`, `ops watch`, `processes logs` (B6b); `budgets set` (merges
flags over current def), `budgets resume` (waits each run), `plugins install|add|update|enable|disable` (`withGrant` asks
for permissions then retries), `packs preview|install|update` (local `.json`/`-` selector, preview + grant) (B7); `trust`
(status → ask → grant), `review comment` (`file:line` positional), `inbox` (`--all` → enum `status`), `inbox read` (2 ops),
`mcp add` (`-- <argv…>`), `memory note` (default `scope`, `--tags a,b`), `sessions enable` (`--off` → required boolean),
`wake` (grammar `<thread> on timer 30m`) (B8a); `share` (2 ops), `accept` (invitation file), `config set` (JSON-or-string
positional value; generator drops json positionals, plan.ts `positionalsOf`), `config export` (`--out` local file),
`config import` (local file/`mao1.`, preview, `--apply`) (B8b); `pair` (QR drawn locally) (B5).

**G3 — `localOnly` (3)** (B0): `ops exposed` — "lists the commands this CLI generates from its own cached manifest";
`triggers run` — "runs the trigger supervisor in this process; a server already runs it under `mao serve`";
`identity` — "who this machine's own calls run as; `mao status --remote` shows the server's runtime".

## 3. Batches, owners, order

| Batch | Executor | Count | Owns (plus its own rows in the shared files below) | Needs |
| ----- | -------- | ----- | -------------------------------------------------- | ----- |
| B0 foundation | x-rc-0 | 3 | NEW `apps/cli/src/remote-flags.ts`, `apps/cli/test/parity.ts`; EDIT `remote.ts`, `exposed/commands.ts` L101-106, `exposed/call.ts` L151, `render-parity.test.ts` (move helpers out), `remote-coverage.test.ts` (test body) | — |
| B1 config/usage | x-rc-1 | 10 | `plugins/mcp/src/harness-exposures.ts` (config.*, usage.report, decisions.recent, operations.explain, installation.info entries), `commands/{config,usage,decisions,ops,federation}.ts` | B0 |
| B2 threads/ws | x-rc-2 | 10 | `harness-exposures.ts` (threads.create, messages.list, capabilities.list, workspaces.*, checkpoints.rewind, processes.start, tools.list entries), `commands/{threads,thread-messages,workspaces,checkpoints,processes,tools}.ts` | B0 |
| B3 budgets/review | x-rc-3 | 11 | `plugins/budgets/src/*` exposure list, `plugins/reviews/src/exposures.ts`, `plugins/skills/src/*` exposure list, `plugins/triggers/src/exposures.ts`, `commands/{budgets,review,skills}.ts` | B0 |
| B4 plugin-manager | x-rc-4 | 12 | `plugins/plugin-manager/src/plugin.ts` L51-110, `commands/{plugins,packs}.ts` | B0 |
| B6a threads remote | x-rc-6a | 9 | `commands/{status,ops,tools,threads,thread-messages}.ts` (functions not deleted by B1/B2) | B0, B1, B2 |
| B6b streams | x-rc-6b | 5 | `remote.ts` (`streamOn` only), `commands/{thread-messages,runs,drafts,ops,processes}.ts` stream fns | B0, B6a |
| B7 admin remote | x-rc-7 | 10 | `commands/{budgets,plugins,packs}.ts` | B0, B3, B4 |
| B8a misc remote | x-rc-8a | 8 | `commands/{trust,review,inbox,mcp,memory,sessions,wake}.ts` | B0, B3 |
| B8b config/fed remote | x-rc-8b | 5 | `commands/{config,federation}.ts` | B0, B1 |
| B5 relay | x-rc-5 | 5 | `plugins/relay/src/*` exposure list, `commands/relay.ts` | B0 + **x-device-scopes landed** (help-link plan: do not touch relay before) |

Order: B0 alone → {B1, B2, B3, B4} in parallel → {B6a, B7, B8a, B8b} → B6b → B5. Total rows removed from `gaps`: 88.
Shared files every batch edits ONLY at its own rows: `apps/cli/src/command-table.ts` (rows at L133-803), `apps/cli/src/cli.ts`
(its group's `Command.make` block), `apps/cli/test/remote-coverage.test.ts` (its `gaps` lines),
`plugins/mcp/src/harness-exposures.ts` (its entries, B1/B2), `docs/reference/commands.md` (regenerated). Neighbouring
deleted lines from two batches can conflict on rebase: lead resolves by keeping both deletions.

## 4. B0 steps (foundation)

B0.1 NEW `apps/cli/src/remote-flags.ts` (no runtime imports; cheap for `--help`):
```ts
export type RemoteTarget = { readonly _tag: 'Local' } | { readonly _tag: 'Remote'; readonly url: string | undefined }
export const remoteFlags = { remote: /* move Flag.Boolean('remote') from exposed/commands.ts L101-104 */, remoteUrl: /* L105-106 */ }
export const targetOf = (flags: { readonly remote: boolean; readonly remoteUrl: Option.Option<string> }): RemoteTarget =>
  flags.remote || Option.isSome(flags.remoteUrl) ? { _tag: 'Remote', url: Option.getOrUndefined(flags.remoteUrl) } : { _tag: 'Local' }
```
`exposed/commands.ts` `leaf` uses `...remoteFlags` and `handle` uses `targetOf(values)`; `exposed/call.ts:151` becomes
`export type CallTarget = RemoteTarget` (import). Check: `pnpm exec vitest run apps/cli/test/remote-generated.test.ts` → pass.

B0.2 `apps/cli/src/remote.ts`: add a `Caller` that hides where a call runs:
```ts
export interface Caller { readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, 'unary'>, input: I) => Effect.Effect<O, CliFailure> }
export const withCaller = <A>(target: RemoteTarget, profile: CliRuntimeOptions /* runtime.ts:158 */, use: (caller: Caller) => Effect.Effect<A, CliFailure, CliEnvironment>)
// Local: withCliRuntime(({ kernel }) => use({ invoke: (op, i) => kernel.invoke(op, i).pipe(Effect.mapError(cliErrors.renderError)) }), profile)
// Remote: withCoreRuntime(() => Effect.flatMap(serverTarget({ url }), server => use({ invoke: (op, i) =>
//   Effect.flatMap(Schema.encodeUnknownEffect(Schema.toCodecJson(op.input))(i) /*mapError renderError*/, body => invokeServer(server, op, body)) })), { pluginLoad: 'off' })
```
(`withCliRuntime`/`withCoreRuntime` from `./runtime.ts`, as compute.ts:7-9 does.) Check: `node --run lint:cycles` → no new cycle.

B0.3 `CommandEntry.remote` (`command-table.ts:43`) adds `| { readonly via: 'remote' }` (doc: "takes `--remote`/`--remote-url`
like generated commands"). `remote-coverage.test.ts`: add `overRemote` (entries with `via === 'remote'`) and in the `live`
test assert each `--help` includes `--remote-url`.

B0.4 NEW `apps/cli/test/parity.ts`: MOVE `recordedIds`, `sortActivities`, `normalize`, `parityRecorder`, `mao`, `firstId` out of
`render-parity.test.ts:105-157` (export them; the test imports them — pure move). ADD:
```ts
/** One `mao serve --port 0` for the scratch home; `check` runs args locally and with `--remote-url`, both must print the same. */
export const remoteParity = (dirs: Scratch, options: { readonly expose: ReadonlyArray<string>; readonly env?: Record<string,string> })
```
It merges `server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose }` into
`<home>/config.json` (read-modify-write, keep other keys), env `MAOCODE_SECRET_ME=me-token`, starts `startCli(['serve','--port','0'])`,
`url = yield* server.nextLine`; `check(name, args)` runs both, normalizes (also `replaceAll(url,'<url>')`), drops the
`--remote-url <url>` pair from the shown line, pushes `name` on mismatch. Template: `remote-generated.test.ts:29-56`.
Check: `pnpm exec vitest run apps/cli/test/render-parity.test.ts` → pass (unchanged artifacts: `jj diff --stat apps/cli/artifacts` empty).

B0.5 G3: `command-table.ts` rows `ops exposed` (L181), `triggers run` (L285), `identity` (L699) get
`remote: { localOnly: '<reason from §2>' }`; delete `'identity'`, `'ops exposed'`, `'triggers run'` from `gaps`.
Check: `pnpm exec vitest run apps/cli/test/remote-coverage.test.ts` → pass. Before the gaps edit it fails (lists the 3).

## 5. Recipe G1 (one generated migration; repeat per command)

R1 Baseline BEFORE touching code: in NEW `apps/cli/test/remote-<batch>.test.ts`, a `live` scenario that creates the state
(threads via `threads new`, scripted turns via `MAOCODE_SCRIPTED_MODEL` like `render-parity.test.ts:159-185`) and calls
`parity.check('<batch>-<cmd>', args)` for each command, incl. one failure case (missing id). Record:
`MAOCODE_RENDER_BASELINE=1 pnpm exec vitest run apps/cli/test/remote-<batch>.test.ts` → files in
`apps/cli/artifacts/render-parity/`. Read each: it must be the real hand-written output, not an error.
R2 Exposure entry (in the owning file): `cli: { path, aliases, flags, positional, capabilities }` + `render` (`Text`/`Table`;
syntax in `plugins/mcp/src/render.ts:3-22`) reproducing the baseline. Spell paths as today (`cli.path: ['review','list']`,
alias the id path `['reviews','list']`); rename flags with `cli.flags` keyed by dotted field (`'scope.operations': 'op'`,
`threadId: 'thread'`, `includeArchived: 'all'`); env fallback `{ field: 'thread', env: 'MAO_THREAD_ID' }`; `capabilities: []`
when the op lives in the core profile (copy what the hand-written command booted).
R3 Delete the hand-written command: its `command-table.ts` row (with `replaces`), its `cli.ts` `Command.make`, its handler and
export key in `commands/<x>.ts`, any now-unused imports; its line in `gaps`. A REPL slash command reusing it
(`replCommands`, command-table.ts:890) keeps working: run `pnpm exec vitest run apps/cli/test/contract.test.ts`.
R4 `node apps/cli/src/main.ts ops exposed --refresh`, then `node apps/cli/src/main.ts <path> --help` lists the same flags
and `--remote-url`.
R5 `pnpm exec vitest run apps/cli/test/remote-<batch>.test.ts` → pass (baseline match). Prove it can fail: change one
character of a render template, rerun → mismatch shown, revert.
R6 Same test file, second `live`: `remoteParity(dirs, { expose: ['@default', '@admin', ...ops not in a group] })`, `check`
each migrated command → `mismatches` `[]`.
Decision rule: if a baseline cannot be matched with Text/Table (or the spelling needs something `cli` lacks), STOP that command:
keep it hand-written, apply recipe G2 instead, and say so in your report (counts move G1 → G2).
`--confirm` commands (`budgets remove`, `triggers remove`) become `--yes` like `trust revoke` did: record their cases AFTER
migration with names `*-unconfirmed` / `*` and a `// Not parity: --confirm became --yes` comment (precedent render-parity.test.ts:321).

## 6. Recipe G2 (hand-written `--remote`)

H1 Baseline as R1 (local output). H2 handler: replace `withCliRuntime(({ kernel }) => … kernel.invoke(op, i) …, profile)` by
`withCaller(target, profile, caller => … caller.invoke(op, i) …)`; files/stdin/terminal prompts stay on this machine and
their CONTENT is sent (`threads import`, `config import`, `accept`, `packs` `-`/`.json`). Directory/git sources are resolved
by the server: say so in the summary text. H3 `cli.ts`: add `...remoteFlags` to the command's flags, pass `targetOf(config)`.
H4 row gets `remote: { via: 'remote' }`; drop its `gaps` line. H5 R5+R6 checks (local baseline unchanged; local == remote).
Streams (B6b) add to `remote.ts`: `streamOn(target, operation, input): Stream<O, CliFailure>` — Local `kernel.stream`; Remote:
`@maocode/sdk/client` `connect(url, { token })` as `apps/tui/src/main.ts:36`, `client.stream(encodedOperation(id,'stream'), input)`,
decode each element with `Schema.toCodecJson(op.output)`. Stream tests use `startCli([...,'--remote-url',url])` + `nextLine`
after posting a message with `threads send` (no sleeps).

## 7. Per-batch notes

1. B1: `usage` bare = `cli.path ['usage','report']`, `aliases [['usage']]`. Verify `node apps/cli/src/main.ts usage` still
   prints the report; if a group root cannot also be a generated leaf (exposed/commands.ts `childrenAt` L136), keep bare
   `usage` hand-written via G2. Same rule for `budgets` (B3), `tools` (B2). `config` flags `--scope`/`--thread` (config.ts `Where`
   L30-38) keep names. `config diff` must keep `deprecationLines` (config.ts L148-160) — use `when` blocks.
2. B2: `threads new` stdout FIRST LINE must be the id (tests everywhere do `stdout.split('\n')[0]`). `tools` shares
   tools.ts with `tool` (B6a): delete only `tools`. `workspaces remove`/`checkpoints rewind` take `confirm: Literal(true)` → `--yes`;
   keep `--force`, `--files`, `--conversation`.
3. B3: `review list`, `envelopes create|list` exposures live in `plugins/reviews/src/exposures.ts:25-114` (comment L100 says
   they stay hand-written: update it). `envelopes create --for` → `maxDuration` (`cli.flags`), `--op` → `scope.operations`.
4. B4: `plugins info` is the biggest render (plugins.ts L129-170); `plugins list` glyphs → `{status|map:enabled=●,disabled=○,failed=✕,pending=◌}`, `pad:N`.
5. B5/B8a: render-parity and other tests use `sessions enable <src>`, `memory note … --tags a,b`, `mcp add … --url`,
   `wake <t> on timer 30m`, `review comment <id> file:1 text`: spelling must not change.

## 8. Do NOT touch

The lead working copy's dirty files (apps/web/src/web/{main,errors,thread-panel,shell-actions}.ts, views/*, apps/web/src/dev.ts,
plugins/webmcp/src/driver.ts, plugins/{agent-loop,threads,reviews}/{src,test} edits, plans/28-goals-queue-todos.md,
.agents/skills/real-model-ui-qa). Other wave-5 tasks: `plugins/relay/**`, `apps/cli/src/commands/relay.ts` (x-device-scopes,
until landed), `plugins/federation/**` (x-remote-*), `packages/runtime/src/exposure.ts` (lead; FEEDBACK 1), `apps/cli/src/turn.ts`,
`repl`/`headless`/`chat`. VISION.md, plans/14, plans/17: lead only. Never raise a lint cap.

## 9. Done criteria (each batch, in its workspace)

1. `pnpm exec vitest run apps/cli/test/remote-coverage.test.ts apps/cli/test/remote-<batch>.test.ts apps/cli/test/render-parity.test.ts apps/cli/test/contract.test.ts apps/cli/test/generated.test.ts apps/cli/test/completions.test.ts` → all pass.
2. `node -e "import('./apps/cli/src/command-table.ts').then(m=>console.log(m.commandTable.filter(e=>e.target.kind!=='local'&&e.remote===undefined).length))"` → previous count minus the batch count (88 → 85 after B0 … → 0 after B5).
3. `node --run lint` → exit 0 (ratchet, cycles, knip: deleted handlers leave no unused exports). `node --run typecheck` → 0.
   `node --run fmt:check` → 0. `node --run docs:check` → 0 (else `node --run docs:build` and commit `docs/reference/commands.md`).
4. Report: commands moved, any G1→G2 fallbacks (with the template/flag that blocked), baseline files added.

## 10. Traps

1. Load-induced `TestTimeoutError`: rerun the file alone before debugging; never lower the 120 s scenario timeouts.
2. Stale generated manifest: after any exposure edit run `node apps/cli/src/main.ts ops exposed --refresh`.
3. `node --run x -- args` (a bare arg after the script is dropped).
4. Remote calls hit `server.expose`: a 403 means the op is not exposed in your test config, not a bug.
5. `remoteParity` starts one server per `live` test: stop it (`server.stop`) and the processes supervisor
   (render-parity.test.ts:179) in a finalizer.
6. A remote `plugins install <dir>` / `mcp add -- cmd` runs on the SERVER's filesystem; tests use the same machine, so
   parity holds — do not "fix" paths.
