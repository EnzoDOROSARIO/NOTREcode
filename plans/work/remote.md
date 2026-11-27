> Status (2026-11-27): **Partly landed**. A1 (list remote threads) and B (run on the account's worker): mzokumqr, prvvzzxy; broader edit and quota paths not proven.

# Plan: remote — shared threads fully remote (VISION §11.6) and turns on the worker that holds the account (§9.6)

Base `main@origin` = `cd71de30`. Executors: `node tooling/agent-workspace/main.ts <name>` (→ `/Users/astahmer/dev/maocode-threads/agent-<name>`).
Read AGENTS.md + PRINCIPLES.md first. `node --run <script>`, never `pnpm run`. Default test timeout 2 s: every new test here
boots installations and sets `15_000` with a `// reason` comment.

## 1. Goal and evidence (measured 2026-11-26 on cd71de30)

1. Remote thread ops: `plugins/federation/src/sharing.ts:77-85` allowlists only `messages.send|list|watch` + `threads.get` for
   threads. `runs.list/get/watch/approve/reject`, `agent.steer/interrupt/events` on a `mao://` thread fail or act locally;
   `grep -rn "contribute(threadsList)" plugins/*/src` → only threads (impl) and members (finalize): no remote source.
2. Paging is mergeable: threads keyset cursor is `${updatedAt}:${id}` split at the FIRST `:` (`plugins/threads/src/store.ts:263-272`),
   so a cursor ending in a `mao://did:key:…` id round-trips into the local store unchanged.
3. Finalize order: `packages/kernel/src/plan.ts:274` reverses ordered finalizers, so a `band: 'outermost'` finalize runs LAST
   (after members' `policy` filter at `plugins/members/src/access.ts:320`), so members cannot drop rows federation authorised.
4. Turns on workers: `plugins/ai-accounts/src/plugin.ts:126` leases `store.list({ kind, host: localHost })` only; README "Open
   items 1": "Running a CLI turn on the worker that holds the profile needs a fleet run with stdin/stream". `fleet/src/protocol.ts`
   has only buffered `RunCommand`→`CommandDone` (no stdin, no stream, no cancel). Worker decode failures are silently dropped
   (`worker.ts:79-80`), so an old worker would hang on a new frame: needs a capability flag.
5. Baseline: `pnpm exec vitest run plugins/federation/test/federation.test.ts` at load 49 → 4/9 `TestTimeoutError 2000ms`
   (move tests ~2.4 s). Load-induced, not a bug: rerun alone; new tests set 15 s.

## 2. Design

A. **Remote thread list** — a federation `finalize` (`band: 'outermost'`) on `threads.list` merges cached remote threads
   (from held thread capabilities whose grantee is the caller's signer key) into the local page by `(updatedAt desc, id desc)`,
   keyset cursor shared with the local store. Marked: `id` is the `mao://` resource (already what `threads.get` route returns),
   `project: null`. Cache table `federation_remote_threads`, TTL refresh inside the call (bounded timeout, stale row kept on
   failure). Skipped when the call is a peer request, when `input.project` is set, or when no thread capability is held.
B. **Routed thread ops** — four internal peer ops on the owner: `peers.thread.read` (runs.list, runs.get; requires
   `messages.list`), `peers.thread.watch` (runs.watch, agent.events; requires `messages.watch`), `peers.thread.act`
   (agent.steer, agent.interrupt; requires `messages.send`), `peers.thread.approve` (runs.approve, runs.reject; its OWN grant
   name, not in `federatedOperations`, so approving is opt-in per invitation). Host checks the run belongs to the named thread,
   then invokes the real op with the peer participant but without `FederatedRequest` (so members' admit guards decide and
   federation's messages capability guard does not refuse local ids). Caller side: `around` (`band: 'outermost'`, ahead of
   agent-runtimes' `policy` arounds) on the 8 ops; remote run ids are `mao://…/thread/<t>/run/<runId>` (`RemoteRunIds`).
C. **fleet.exec** — subscription: one program (no shell) on a named worker inside the synced workspace snapshot, env +
   stdin, streams `Stdout|Stderr|Exited`, interrupt → `Cancel` frame kills the group. Workers advertise `streams: true`.
D. **Remote turns** — `ExternalAccountLease.host?`; agent-runtimes runs the CLI via `fleet.exec` (by id, no dep) when the
   lease names a worker; ai-accounts option `remoteTurns` (default false) also leases accounts on connected workers.
   Edits the CLI makes stay in the worker's snapshot (not carried back) — documented limitation + plans/17 row.

## 3. Chunks (disjoint files) — A1→flash-1, A2→flash-2, B→flash-3, C→flash-4 (start C on B's landed revision: `--revision <B>`)

Files NOT to touch (all chunks): `apps/web/**`, `apps/cli/**`, `plugins/webmcp/**`, `plans/28-*`, `.agents/**`, `plugins/threads/**`
(share chunk B owns it), `plugins/members/**`, `plugins/ai-accounts/src/models-routing.ts` (+test; small.md), `plugins/agent-loop/**`,
`plugins/runs/**`, `packages/kernel/**`. VISION.md / plans/17 rows: append only, at the end of the relevant table.

### Chunk A1 (flash-1): remote threads in `threads.list` — files: `plugins/federation/src/{remote-thread-list.ts (new),store.ts,plugin.ts}`, `plugins/federation/test/remote-list.test.ts` (new), README

A1.1 New `src/remote-thread-list.ts`, pure, no Effect: 
```ts
export interface ThreadRow { readonly id: string; readonly updatedAt: number; readonly archivedAt: number | null }
const parseCursor = (raw: string | undefined) => { /* same as threads store: split at FIRST ':' ; undefined when absent/bad */ }
const after = (row, cursor) => cursor === undefined || row.updatedAt < cursor.updatedAt || (row.updatedAt === cursor.updatedAt && row.id < cursor.id)
const newestFirst = (a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
export const mergeThreadPages = <T extends ThreadRow>(o: { local: { threads: ReadonlyArray<T>; next: string | null }; remote: ReadonlyArray<T>; limit: number; cursor: string | undefined; includeArchived: boolean }) => {
  const remote = o.remote.filter(r => (o.includeArchived || r.archivedAt === null) && after(r, parseCursor(o.cursor)))
  const merged = [...o.local.threads, ...remote].sort(newestFirst); const page = merged.slice(0, o.limit); const last = page.at(-1)
  return { threads: page, next: (o.local.next !== null || merged.length > o.limit) && last !== undefined ? `${last.updatedAt}:${last.id}` : null }
}
```
Test first (`test/remote-list.test.ts`, `describe('mergeThreadPages')`, plain `it`): interleave 3 local + 2 remote at limit 2 →
pages [L3,R2] [L2,R1] [L1] with `next` null at end; cursor ending in `mao://did:key:z…/thread/x` parses; archived remote hidden
unless `includeArchived`. Before: import fails (file missing). Check: `pnpm exec vitest run plugins/federation/test/remote-list.test.ts`.

A1.2 `src/store.ts`: append a migration to `migrations` (copy the shape of the last entry; never edit old ones):
`CREATE TABLE federation_remote_threads (resource TEXT PRIMARY KEY, grantee TEXT NOT NULL, thread TEXT NOT NULL, fetched_at INTEGER NOT NULL)`.
Add to `makeFederationStore`: `remoteThreads(grantee) → ReadonlyArray<{resource, thread: unknown(JSON.parse), fetchedAt}>`,
`saveRemoteThread({resource, grantee, thread: Json, fetchedAt})` (INSERT … ON CONFLICT(resource) DO UPDATE). Errors via the
existing `failStorage` helper. Decode the JSON with `Schema.decodeUnknownEffect(Schema.toCodecJson(Thread))` at the read site.

A1.3 `src/plugin.ts`: `FederationOptions` gains `remoteThreads?: { readonly enabled?: boolean; readonly ttlMs?: number; readonly timeoutMs?: number }`
(defaults true / 30_000 / 2_000; JSDoc each). In setup, after `responseFailure`… add `remoteThreadsFor(participant)`:
1. `signer = PeerClient.resolveSigner(deps, participant)`; undefined → `[]`.
2. `held = (yield* store.heldCapabilities()).filter(c => c.capability.grantee === signer.key.did && ResourceIds.parse(c.capability.resource) !== undefined && c.capability.operations.includes('messages.list') && c.capability.expiresAt > now)`.
3. `cached = store.remoteThreads(signer.key.did)`; stale = held whose row is missing or `fetchedAt + ttlMs < now`.
4. `Effect.forEach(stale, refresh, { concurrency: 4, discard: true })` where refresh = `kernel.invoke(threadsGet, { thread: resource })`
   under the same invocation, `Effect.timeout(timeoutMs)`, then `saveRemoteThread`; `Effect.catchCause` → `Effect.logDebug` (stale row kept).
5. Return rows (re-read) for resources still in `held` (revoked/expired drop out), decoded as `Thread`.
Contribution, placed right after the `contribute(threadsGet).impl({...})` block:
```ts
contribute(threadsList).finalize({ name: 'remote-threads', band: 'outermost', map: (output, input) => Effect.gen(function* () {
  if (options.remoteThreads?.enabled === false || input.project !== undefined) return output
  if (Option.isSome(yield* Effect.serviceOption(FederatedRequest))) return output
  const remote = yield* remoteThreadsFor((yield* CurrentInvocation).participant)
  if (remote.length === 0) return output
  return mergeThreadPages({ local: output, remote, limit: input.limit ?? 50 /* = @maocode/threads defaultPageSize */, cursor: input.cursor, includeArchived: input.includeArchived === true })
}).pipe(Effect.catchCause(cause => Effect.as(Effect.logWarning('remote threads left out of threads.list', { cause }), output))) }),
```
Import `threadsList` from `@maocode/threads/contracts`.

A1.4 Two-installation tests in `test/remote-list.test.ts` (`describe.concurrent`, `it.live(…, 15_000 // two installations + HTTP)`, use
`startPair`, `as`, `overTheWire` from `./harness.ts`; copy grant/accept lines from `federation.test.ts:27-38`):
1. "B lists A's shared thread beside its own, marked by its mao:// id": B creates 2 local threads, A shares 1 → B's
   `threads.list {limit: 2}` as bob, then page 2 with `next` → ids union = 2 local + `resource`; remote row `project === null`.
2. "cached: a second list inside the TTL makes no peer call": count `shares.audit` rows on A with `operation === 'threads.get'`
   (import `sharesAudit` from `../src/sharing-contracts.ts`) → exactly 1 after two lists (default TTL 30 s).
3. "only the grantee sees it": carol (another participant key on B, no capability) lists → no `mao://` row.
4. "an unreachable owner keeps the cached row": start A and B with two `startInstallation` calls (as `sharing.test.ts:53`),
   A inside a nested `Effect.scoped` that closes after B's first list; B uses `federation: { remoteThreads: { ttlMs: 0 } }`;
   B's second list → row still present, the call succeeded.
Before-fix proof: tests 1–2 fail on main (no remote row). Check: `pnpm exec vitest run plugins/federation/test/remote-list.test.ts`.

A1.5 README `plugins/federation/README.md`: one paragraph under "Use" ("Remote threads in the list"), option table row.

### Chunk A2 (flash-2): routed thread ops — files: `plugins/federation/src/{remote-run-ids.ts,remote-thread-contracts.ts,remote-thread-routes.ts}` (new), `sharing.ts` (allowlist only), `plugin.ts` (operations array tail + one spread), `contracts.ts` (one export line), `package.json`, `plugins/federation/test/remote-ops.test.ts` (new), README

A2.1 `package.json` deps: add `"@maocode/agent-loop": "workspace:*"` (contracts subpath only; no cycle: agent-loop does not
depend on federation). Then `pnpm install --offline` once in the workspace (link only). Check `node --run lint:cycles` → pass.

A2.2 `src/remote-run-ids.ts`: `RemoteRunIds.of({resource, runId}) = \`${resource}/run/${runId}\``; `parse(value)` with
`/^(mao:\/\/z[1-9A-HJ-NP-Za-km-z]+\/thread\/[A-Za-z0-9_-]+)\/run\/([^/\s]+)$/` → `{resource, runId} | undefined`.
`qualify(json, {resource, localThread}): Json` — deep copy; in objects, key `threadId` with value `=== localThread` → `resource`;
keys `runId`/`parentRunId` with a string value not already remote → `of(...)`; do not descend into keys `input`, `output`, `pin`.
Unit tests in `test/remote-ops.test.ts` (`describe('RemoteRunIds')`): of/parse round trip; `parse('mao://…/thread/x')` undefined; qualify on a RunSummary-shaped object.

A2.3 `src/remote-thread-contracts.ts` (export from `contracts.ts` with `export * from './remote-thread-contracts.ts'`):
```ts
const forward = <const Ops extends readonly [string, ...string[]]>(ops: Ops) => Schema.Struct({ thread: ResourceId, operation: Schema.Literals(ops), input: Schema.Json })
export const peersThreadRead = defineOperation({ id: 'peers.thread.read', kind: 'query', input: forward(['runs.list', 'runs.get']), output: Schema.Json, error: PeerError, description: '…Internal: peers call it on the installation hosting the thread.' })
export const peersThreadWatch = … id 'peers.thread.watch', kind 'subscription', ops ['runs.watch', 'agent.events']
export const peersThreadAct = … id 'peers.thread.act', kind 'mutation', ops ['agent.steer', 'agent.interrupt'] ("Runs only when a peer participant asked.")
export const peersThreadApprove = … id 'peers.thread.approve', kind 'mutation', ops ['runs.approve', 'runs.reject']
```
Error: `Schema.Union([PeerError.members…, ThreadNotFound])` is fine as `PeerError` + kernel `OperationDenied` (an InvokeError).

A2.4 `sharing.ts` `builtinPeerOperations` (after the `threads.get` line) add:
`{ operation: 'peers.thread.read', resourceKind: 'thread', resourceField: 'thread', requires: 'messages.list' }`, `… watch … requires: 'messages.watch'`,
`… act … requires: 'messages.send'`, `{ operation: 'peers.thread.approve', resourceKind: 'thread', resourceField: 'thread' }` (no `requires`: grant names it).
Do NOT change `federatedOperations`. Check: `pnpm exec vitest run plugins/federation/test/sharing.test.ts plugins/federation/test/identities.test.ts` → pass.

A2.5 `src/remote-thread-routes.ts`: `export const remoteThreadContributions = (o: { self: KeyIdentity; store: FederationStore; deps: FederationDeps }) => [...]`.
Host side (impls, `strength: 'default'`), one helper `hostForward(input)`:
1. `parsed = ResourceIds.parse(input.thread)`; hosted here = `hostRecord?.record.installation === self.did` or (no record and `parsed.owner === self.did`); else `UnknownResource` ("the thread is hosted elsewhere; retry so the peer follows the redirect").
2. `fields = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))(input.input)` (none → `InvalidRecord`).
3. Thread-keyed ops (`runs.list`, `agent.events`): `{ ...fields, threadId: parsed.thread }`. Run-keyed ops: `runId` string required;
   `asOwnWork(kernel.invoke(runsGet, { runId }))` → `threadId !== parsed.thread` → `OperationDenied({ operationId, reason: 'the run belongs to another thread', by: 'federation', hint: 'use a run of the shared thread (runs.list on it)' })`.
4. Run it: `asOwnWork(kernel.invokeEncoded(operation, rewritten))` (stream: `kernel.streamEncoded`), keeping `CurrentInvocation`
   (peer participant ⇒ members' guards apply). Map `OperationFailed` wire errors to `PeerCallFailed` (copy `byId` in sharing.ts:151).
   Move `asOwnWork` (sharing.ts:165) to a tiny exported helper if needed; do not duplicate it.
Caller side (`around`, `band: 'outermost'`, name `remote-<op>`) on `runsList` (when `input.threadId` routes remote), `runsGet`,
`runsWatch`, `runsApprove`, `runsReject`, `agentSteer`, `agentInterrupt` (when `RemoteRunIds.parse(input.runId)`), `agentEvents`
(when `input.threadId` routes remote; `input.runId` remote → use its resource). Remote = `ResourceIds.parse(x)` and no
`FederatedRequest` and `store.hostRecord(x)` names another installation (copy `routeOf` logic, plugin.ts:248-257). Forward:
`PeerClient.call(deps, { resource, operation: 'peers.thread.read'|…, input: { thread: resource, operation: op.id, input: encodedInput with runId := host runId }, participant, correlationId })`
(`PeerClient.watch` for the two subscriptions), then `qualify`, then `Schema.decodeUnknownEffect(Schema.toCodecJson(op.output))`.
Errors: `PeerCallFailed` whose `error` decodes with `Schema.toCodecJson(op.error)` → that error; otherwise runs ops →
`new JournalError({ operation: op.id, message: \`remote host: ${e._tag}\`, hint })`, agent ops → `new AgentLoopFailure({ message, hint })`,
`agent.events` (no error channel) → log warning and end the stream. `OperationDenied` passes through. Wrap every route with
`whenLoaded` (runs / agent-loop may be absent). Register: `...remoteThreadContributions({ self, store, deps }).map(whenLoaded)` after
the `...sharingContributions(...)` spread; add the 4 ops at the END of the plugin `operations` array.

A2.6 Tests `test/remote-ops.test.ts` — real installations with the agent loop: `startAgentInstallation` (`./agent-installation.ts`)
for A (`turns: [{ toolCall … }]` copying an approval-asking turn from `agents.test.ts`/`approvals` usage there, `approvals: { mode: 'ask' }`)
and a plain `startInstallation` for B. `it.live(…, 15_000 // two installations, scripted turn)`:
1. B `runs.list { threadId: resource }` as bob → one run, `runId` starts with `${resource}/run/`, `threadId === resource`.
2. B `runs.get` + `runs.watch` (take until `waitingApproval`) on that remote run id.
3. Without `peers.thread.approve` in the grant: B `runs.approve` → `OperationDenied` (by `…:federation/capability`). With it: approve → A's run completes.
4. B `agent.steer { runId, text, mode: 'next-step' }` → A's thread gets the text message authored by bob's did; `agent.interrupt` → A's run `cancelled`.
5. Grant on thread X, run of thread Y: hand-craft `peers.thread.act` with `runId` of Y → denied "belongs to another thread".
6. Members: copy `agent-mail.test.ts:188-230` (members built-in on the host, org without bob) → B `agent.steer` refused by `members/access`.
Before-fix proof: on main, test 1 returns `[]` (runs.list of an unknown thread id) / test 3 approves nothing. Check: `pnpm exec vitest run plugins/federation/test/remote-ops.test.ts`.

### Chunk B (flash-3): `fleet.exec` — files: `plugins/fleet/src/{protocol,coordinator,worker,contracts,plugin,index}.ts`, `plugins/fleet/test/exec.test.ts` (new), `plugins/fleet/README.md`

B1 `protocol.ts`: `WorkerCapabilities.streams: Schema.optionalKey(Schema.Boolean)`. `CoordinatorMessage` += `RunStream { requestId, snapshotId, binary, args: Array(String), env: Record(String, NullOr(String)), stdin: NullOr(String), cwd, timeoutMs: optional(Number) }`, `Cancel { requestId }`.
`WorkerMessage` += `Output { requestId, stream: Literals(['stdout','stderr']), text }`, `StreamDone { requestId, exitCode: NullOr(Number), signal: NullOr(String), timedOut: Boolean }`.
B2 `contracts.ts`: `FleetExecEvent = Union(TaggedStruct('Stdout',{text}), TaggedStruct('Stderr',{text}), TaggedStruct('Exited',{exitCode: NullOr(Number), signal: NullOr(String), timedOut: Boolean, ranOn: String}))`;
`fleetExec = defineOperation({ id: 'fleet.exec', kind: 'subscription', input: { workerId: String, binary: String, args: Array(String), env: optionalKey(Record(String, NullOr(String))), stdin: optionalKey(String), cwd: optional(String), workspace: optional(String), timeoutMs: optional(Int≥1) }, output: FleetExecEvent, error: FleetError })`,
description says no shell, streamed, interrupt kills the process group, "Runs only when the user asked or an agent runtime runs a turn on that worker." Add to `fleetOperations`, NOT to `fleetOperationIds` (in-process seam like await/drain: arbitrary exec is not exposed to clients). Export from `index.ts`.
B3 `worker.ts`: advertise `streams: true` in Hello. `RunStream` handler: `resolveInside` cwd (else `Failed`), `spawner.spawn(ChildProcess.make(binary, args, { cwd, env (null→undefined), extendEnv: true, stdin: stdin===null?'ignore':'pipe', stdout:'pipe', stderr:'pipe', forceKillAfter: '1 second' }))` (copy agent-runtimes `process.ts:45-76`), forward decoded text chunks as `Output`, then `StreamDone`; `timeoutMs` via `Effect.timeoutOption`. Track `running = new Map<requestId, Fiber>`: change `serve` so a `RunStream` fork is stored; `Cancel` → `Fiber.interrupt` (scope close kills the group).
B4 `coordinator.ts`: `WorkerSession.streams: Map<string, Queue.Queue<WorkerMessage, WorkerUnavailable | Cause.Done>>`. In `receive`: `Output` → offer to `streams.get(id)`; `StreamDone`/`Failed` with a stream entry → offer then `Queue.end` and delete; else existing pending path. `markLost` fails every stream queue. New `runStream(input): Stream<WorkerMessage, WorkerUnavailable | LeaseExpired>`: `liveSession`; `session.capabilities.streams !== true` → `WorkerUnavailable({ message: \`worker ${id} runs a maocode without streamed commands\`, hint: 'Upgrade maocode on that machine (mao upgrade), then rejoin it with mao worker join.' })`; register queue, send `RunStream`, `Stream.fromQueue` raced with `watchLease`, `Stream.ensuring`: if not finished send `Cancel` and delete. Return it from the coordinator object.
B5 `plugin.ts`: `contribute(fleetExec).impl({ name: 'coordinator', strength: 'default', run })`: worker live else `NoSuchWorker` (copy plugin.ts:324-330); `normalizeCwd`; `snapshotOf(rootOf(input))` + `coordinator.syncSnapshot` (Effects → `Stream.unwrap`); map frames to `FleetExecEvent` (`ranOn: workerId`); errors via `workerFailure`.
B6 Tests `test/exec.test.ts` with `cluster.ts` (in-process worker, `it.live(…, 15_000 // real worker + processes)`): (1) `node -e` printing 3 lines to stdout + 1 to stderr reading stdin → events in order, `Exited{exitCode:0, ranOn:'w1'}`, stdin echoed; env var set and a null env removes an inherited one; (2) a hanging `node -e 'setInterval(()=>{},1e3)'`: take the first `Stdout`, interrupt the stream → worker `onMessage` saw `Cancel` and the child pid is gone (`process.kill(pid, 0)` throws; print `process.pid` first); (3) a worker whose Hello lacks `streams` (craft with `runWorker` override? simplest: coordinator unit using a fake connection is heavy) → instead assert `fleet.workers`… **skip** (3) and keep it in verification debt.
Before: `fleetExec` import fails. Check: `pnpm exec vitest run plugins/fleet/test/exec.test.ts plugins/fleet/test/fleet.test.ts`.

### Chunk C (flash-4, after B lands): remote turns — files: `plugins/agent-runtimes/src/{contracts.ts,turn.ts,remote-process.ts (new)}`, `plugins/agent-runtimes/test/{remote.system.test.ts (new),package.json}`, `plugins/ai-accounts/src/{plugin.ts,options.ts}`, `plugins/ai-accounts/test/accounts.test.ts`, both READMEs

C1 `agent-runtimes/src/contracts.ts`: `ExternalAccountLease.host: Schema.optionalKey(Schema.String)` (absent or `'local'` = here);
`ExternalProcessResult.ranOn: Schema.optionalKey(Schema.String)`.
C2 New `remote-process.ts`: `runRemoteExternalProcess(request: ProcessRequest<E> & { workerId: string; workspace: string })`:
`kernel.streamEncoded('fleet.exec', { workerId, binary, args: [...extraArgs, ...protocol.args({prompt, sessionId})], env: environment, ...(stdin===null?{}:{stdin}), workspace })`,
decode each element with a LOCAL copy of `FleetExecEvent` (agent-runtimes must not depend on fleet; ai-accounts' `cli-runner.ts:132-175` is the precedent).
Stdout text → OSC scanner (`makeOscScanner`, as process.ts:91-103) → a line splitter (keep the remainder between chunks, flush at end) → `protocol.parseLine` → `onEvents`.
Stderr → last 20 lines. `register(Fiber.interrupt(fiber))` where fiber runs the stream (interrupt ⇒ `Cancel`). A missing `fleet.exec`
(`ResolutionError`) → `ExternalAgentFailure({ hint: 'Load the fleet plugin (fleet.enabled) so turns can run on worker <id>, or move the account to this machine.' })`.
Return the same shape as `runExternalProcess` plus `ranOn: workerId`.
C3 `turn.ts` attempts (L214): `leased.host === undefined || leased.host === 'local' ? runExternalProcess(...) : runRemoteExternalProcess({ ...same, workerId: leased.host, workspace: root.root })`; put `ranOn` (`'local'` or worker) into the result.
C4 `ai-accounts`: option `remoteTurns: Schema.optionalKey(Schema.Boolean)` in `options.ts` (JSDoc: "Also lease accounts whose CLI profile lives on a fleet worker; the turn runs there. Off by default."). In `plugin.ts:124-131`: when the local list is empty or `select` fails `NoAccountAvailable` and `remoteTurns === true`, for each distinct `host !== localHost` of `store.list({ kind })` try `accounts.select({ kind, host, thread, exclude })`; first success → `{ account, environment: accounts.environmentOf(account), host }`. Keep the error message listing every skipped account from all hosts. Check `accountsSelect` input accepts `host` (`contracts.ts:341`).
C5 Tests: (a) `ai-accounts/test/accounts.test.ts` + stand-in `fleet.run` (copy the README line-168 test's fixture): `remoteTurns: true`, only a remote claude account on `w1` → lease `host === 'w1'` and env names the worker profile; `remoteTurns` unset → `account: null` (unchanged). (b) `agent-runtimes/test/remote.system.test.ts` (add `"@maocode/fleet": "workspace:*"` to test/package.json, `pnpm install --offline`): `session({ mode: 'claude', plugins: [hostedFleetPlugin({ listen: { host: '127.0.0.1', port: 0 } }) wrapped like withSpawner + crypto, accountRouter returning host 'w1'] })`, start `runWorker` (fleet `cluster.ts` shows enroll+join) with its own home; `agent.run { wait: true }` → the posted text contains `cwd:<worker home>/runs/` and `profile:` of the leased dir (fake-cli prints both), `runs.get` output `ranOn === 'w1'`; `--fake-hang` + `agent.interrupt` → run `cancelled`. `it.live(…, 20_000 // worker + fake CLI processes)`.
Before: lease has no host / the text shows the coordinator workspace cwd. Check: `pnpm exec vitest run plugins/agent-runtimes/test/remote.system.test.ts plugins/ai-accounts/test/accounts.test.ts`.
C6 READMEs: ai-accounts "Open items 1" rewritten (quota reads still local-only); agent-runtimes "Remote turns" section (snapshot edits stay on the worker).

## 4. Traps

1. 2 s default timeout + load 30–60: a `TestTimeoutError` at ~2.4 s is load; rerun the file alone. Never raise the global timeout.
2. `node --run` forwards args only after `--`. Lint ratchet: never raise caps (`tooling/lint-ratchet/caps.json`).
3. No `node:*` imports; no `as` casts; one object argument; arrow functions; `Effect.fn`/spans on new effectful helpers
   (`federation remote-threads refresh`, `fleet exec`, `agent.external remote process`; ids and counts only).
4. Peer-side inner calls MUST use `asOwnWork` (drop `FederatedRequest`) or federation's own `messages.send` guard denies local ids.
5. Around bands: federation routes are `outermost`, or B's own agent-runtimes `policy` around kills a local process for a remote run id.
6. Workers silently drop unknown frames: never send `RunStream` to a worker without `streams: true`.
7. `threads.list` finalize must never fail the list (catch → log → local page); a peer request never gets remote rows.
8. Two executors touch `plugins/federation/src/plugin.ts`: A1 inserts after the `threadsGet` impl block; A2 appends to the
   `operations` array end and after `...sharingContributions(...)`. Keep hunks there only.

## 5. Done criteria (each chunk in its workspace, then the lead once on the merged line)

1. Focused: the chunk's `pnpm exec vitest run <new test files> <touched existing test files>` → all pass (rerun alone if a 2 s timeout under load).
2. `pnpm exec vitest run plugins/federation plugins/fleet plugins/agent-runtimes plugins/ai-accounts` → no new failures vs main.
3. `node --run typecheck` → 0 errors; `node --run lint` → pass (ratchet, cycles, knip caps); `node --run fmt:check` → clean.
4. `node --run audit -- plugins/federation` (and `plugins/fleet`) → no new error.
5. Docs: README sections above; append rows: VISION §11.6 → "runs, approvals, steer, interrupt and agent events route to the
   owner; remote threads are listed (threads.watch not yet)"; §9.6 → "turns run on the worker holding the account (opt-in
   `remoteTurns`); edits stay on the worker"; plans/17: remote-list in web UI unverified in a browser (web untouched: a
   `mao://` badge in `apps/web/src/web/views/thread-list.ts` waits for the other session's web edits), `threads.watch` remote
   source, old-worker `streams` refusal untested, worker edits not carried back.

Unverified by this plan: web badge and browser proof; `threads.watch`/`threads.search` remote sources; real subscription CLI on a real second machine.
