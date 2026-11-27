> Status (2026-11-27): **Landed**. A (chain), B (peer refusal), C (question relay): qlypmsxu, stkzxwxx, oxkqlmty.

# Plan: delegation chain on every action (VISION §6.3)

## Goal and root cause

The kernel already carries a chain: `Participant.onBehalfOf?: Participant` is recursive
(`packages/kernel/src/invocation.ts:31-36`), and members decides an agent as the root of it (`subjectOf`,
`plugins/members/src/policy.ts:111`). The chain is lost or forged at four seams (read on main@origin, 2026-11-25):

1. `agent.run` flattens the caller: `user: { id, kind }` (`plugins/agent-loop/src/plugin.ts:249`, schema
   `plugins/agent-loop/src/turn.ts:33`; same in `plugins/agent-runtimes/src/plugin.ts:156`, `contracts.ts:114`,
   `turn.ts:76`). A subagent started by `delegation:<thread>` (which keeps the chain, `plugins/delegation/src/plugin.ts:191`)
   acts for `delegation:<thread>` only: the human is gone, and members (fails closed) decides the child as an automation.
2. Triggers keep only `createdBy: string` and guess its kind (`plugins/triggers/src/pipeline.ts:15-19`): the
   delegation wake turn of a coordinator acts for `agent:coordinator`, not the human.
3. Messages store author + one hop (`plugins/threads/src/plugin.ts:312-318`); runs store nothing but `input.user`.
4. A peer's `onBehalfOf` is unsigned and taken verbatim (`plugins/federation/src/participant.ts:5-17`,
   `server.ts:114-118`). A request signed by peer `bob` with `onBehalfOf: { id: 'local', kind: 'human' }` makes members'
   subject `local`, which is in `installationOwners` (`plugins/members/src/access.ts:176`, `policy.ts:164`): allowed
   everything inside the capability, and the message is recorded "on behalf of local".

Design (no change to `Kernel.invoke`; rule 7 holds: the chain is the existing optional field, no new per-call work):

- Kernel: one new file `packages/kernel/src/delegation.ts` with pure helpers + the one recursive codec, so the three
  ad-hoc participant schemas stop truncating. Domain-agnostic: it only walks `onBehalfOf`.
- Propagation: `agent.run`/`agent.external` keep the full caller; triggers store their creator participant.
- Recording: messages gain `chain` (hops above the author, nearest first, last = principal); runs record it through
  `input.user` (visible in `mao runs get`); traces get `principal.id` (opt-in observability plugin).
- Peers: a hop above the signed leaf must carry the leaf's installation; members never climbs past a foreign hop.
- webmcp: no change (it calls through the page's transport connection; the server derives the participant from the
  token, `packages/transport/src/server.ts:101`).

## Do not touch

Other session: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`,
`apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`.
Wave-5 `small` plan: `packages/kernel/src/when-loaded.ts`, `plugins/ai-accounts/**`, `plugins/agent-presets/**`,
`plugins/presence/**`, `apps/cli/src/profile.ts`. Lead only: `VISION.md`, `plans/14-gap-audit.md`, `plans/17-*`.
Each chunk touches only its own list below.

## Chunk A — executor 1: kernel helper, propagation, recording

Files: `packages/kernel/src/delegation.ts` (new), `packages/kernel/src/index.ts`, `packages/kernel/test/delegation.test.ts`
(new), `plugins/agent-loop/src/{plugin.ts,turn.ts}`, `plugins/agent-runtimes/src/{contracts.ts,plugin.ts,turn.ts}`,
`plugins/threads/src/{contracts.ts,store.ts,plugin.ts}`, `plugins/threads/test/messages.test.ts`,
`plugins/triggers/src/{contracts.ts,store.ts,plugin.ts,pipeline.ts}`, `plugins/delegation/test/delegation.test.ts`,
`packages/sdk/src/generated/**` (regenerated only).

A1. Kernel helpers. Create `packages/kernel/src/delegation.ts`:

```ts
import { Schema } from 'effect'
import type { Participant } from './invocation.ts'
import { participantKinds } from './vocabulary.ts'

/** Hops kept when walking a chain: bounds a cycle or a runaway re-delegation. */
export const maxChainDepth = 16

/** The participant first, then whoever it acts for, up to the principal. */
export const delegationChain = (participant: Participant): ReadonlyArray<Participant> => {
  const hops: Array<Participant> = []
  for (let hop: Participant | undefined = participant; hop !== undefined && hops.length < maxChainDepth; hop = hop.onBehalfOf) hops.push(hop)
  return hops
}

/** The root of the chain: the person (or service) every hop ultimately acts for. */
export const principalOf = (participant: Participant): Participant => delegationChain(participant).at(-1) ?? participant

export const ParticipantSchema: Schema.Codec<Participant> = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(participantKinds),
  installation: Schema.optionalKey(Schema.String),
  onBehalfOf: Schema.optionalKey(Schema.suspend((): Schema.Codec<Participant> => ParticipantSchema)),
})
```

If `Schema.Codec<Participant>` does not type-check (kind literal vs registry), copy the exact form of
`packages/transport/src/protocol.ts:14-19`, which compiles today. Export all four from `packages/kernel/src/index.ts`
(next to the `vocabulary.ts` export, line 46).
Test `packages/kernel/test/delegation.test.ts` (`@effect/vitest`, `it`/`assert`): chain of agent→automation→human gives
ids `['agent:a','delegation:t','alice']`, `principalOf(...).id === 'alice'`; a 20-hop chain yields 16; a nested
3-hop value round-trips `Schema.encodeSync`/`decodeUnknownSync(ParticipantSchema)` with `deepStrictEqual`.
Check: `pnpm exec vitest run packages/kernel/test/delegation.test.ts` → all pass.

A2. Agent turns keep the chain (the regression test is A6; write A6 first and show it failing).
1. `plugins/agent-loop/src/turn.ts:33`: `user: ParticipantSchema,` (import from `@maocode/kernel`). Old rows
   `{id, kind}` still decode. Line 263: `const user: Participant = input.user`. Leave line 430 (`startedBy`) as is.
2. `plugins/agent-loop/src/plugin.ts:249`: `user: caller.participant,`.
3. `plugins/agent-runtimes/src/contracts.ts:114`: `user: ParticipantSchema,`; `plugin.ts:156`: `user: caller.participant,`;
   `turn.ts:76`: `onBehalfOf: input.user`.
Check: `pnpm exec vitest run plugins/agent-loop/test/agent-loop.test.ts plugins/agent-runtimes` → pass (the
`onBehalfOf: 'local'` assertion at agent-loop.test.ts:403 must still hold).

A3. Messages record the chain.
1. `plugins/threads/src/contracts.ts` Message struct (line ~70): after `onBehalfOf`, add
   `/** Every hop above the author, nearest first; the last is the principal. Absent when the author acts for nobody. */`
   `chain: Schema.optionalKey(Schema.Array(ParticipantRef)),`.
2. `plugins/threads/src/store.ts`: append migration `{ id: '005-messages-chain', run: …ALTER TABLE messages ADD COLUMN
   chain TEXT }` (copy the `004-threads-links` shape). `MessageRow` (~line 137): `chain: Schema.NullOr(ChainJson)` with
   `const ChainJson = Schema.fromJsonString(Schema.Array(ParticipantRefSchema))`. `messageColumns` (line 201) gains
   `chain`. `toMessage`: spread `...(row.chain === null ? {} : { chain: row.chain })`. `NewMessage` gains
   `readonly chain: ReadonlyArray<ParticipantRef> | null`; both INSERTs (lines ~315 and ~426) write the encoded chain.
   The import/fork insert passes the source message's `chain ?? null` verbatim.
3. `plugins/threads/src/plugin.ts:312-318`: `chain: onBehalfOf === undefined ? null : delegationChain(onBehalfOf).map(toRef)`.
   Lines 223/262 (fork/import copies): pass `chain: message.chain ?? null`.
4. Test in `plugins/threads/test/messages.test.ts` (copy an existing `messages.send` test's setup): send as
   `{ id:'agent:w', kind:'agent', onBehalfOf:{ id:'delegation:t', kind:'automation', onBehalfOf:{ id:'alice', kind:'human' } } }`
   → `message.onBehalfOf?.id === 'delegation:t'`, `message.chain?.map(h => h.id)` deep-equals `['delegation:t','alice']`;
   sent as a plain human → `'chain' in message === false`. Re-list with `messagesList` and assert the same (proves storage).
   Before: the chain assertion fails (`undefined`).
5. `node --run sdk:gen`, then inspect `jj diff packages/sdk` (only `chain` added). `plugins/threads/test/migrations.test.ts`
   may list migration ids: update it if it fails.
Check: `pnpm exec vitest run plugins/threads/test` → pass.

A4. Triggers act for their creator's whole chain.
1. `plugins/triggers/src/contracts.ts:88`: after `createdBy`, `/** Who created it, with the chain it acted for; absent on
   older rows and file triggers. */ creator: Schema.optionalKey(ParticipantSchema),`.
2. `plugins/triggers/src/store.ts`: migration `{ id: '002-triggers-creator', … ALTER TABLE triggers ADD COLUMN creator TEXT }`
   (same `statements(...)` helper as `001`); `TriggerRow.creator: Schema.NullOr(json(ParticipantSchema))`; `toTrigger`
   spreads it when non-null; the INSERT (line 210) writes it (null when absent). Check whether the select uses `*` or a
   column list and add `creator` if needed.
3. `plugins/triggers/src/plugin.ts:216`: next to `createdBy`, `creator` = new → `invocation.participant`, existing →
   stored `creator` (omit the key when undefined). File triggers (`'project'` service, line 620) get it too: harmless.
4. `plugins/triggers/src/pipeline.ts:15-19`: `onBehalfOf: trigger.creator ?? { id: trigger.createdBy, kind: … }` (keep
   the old guess as the fallback for old rows).
Check: `pnpm exec vitest run plugins/triggers` → pass.

A5. (none: runs record the chain through `input.user`; `runs.get` shows it.)

A6. Regression tests in `plugins/delegation/test/delegation.test.ts`.
1. Add a fixture plugin `fixture.whoami` (mutation, input `Schema.Struct({})`, output
   `Schema.Struct({ chain: Schema.Array(Schema.String) })`) whose impl reads `CurrentInvocation`, computes
   `delegationChain(invocation.participant).map(p => p.id)`, offers it to a `Queue` the test owns and returns it (no admit
   guard). Pass it via `session(home, use, [fixture])`.
2. Add agent `{ id: 'auditor', systemPrompt: 'AUDITOR: call the tool.', tools: ['fixture.whoami'] }` to the
   agentLoopPlugin agents (line 70), and to `router` first: `if (request.system?.includes('AUDITOR') === true) return
   request.messages.at(-1)?.role === 'tool' ? { text: ['checked'] } : { toolCalls: [{ name: 'fixture_whoami', params: {} }] }`.
3. Test `'agent → subagent → tool call keeps the human at the root of the chain'`: create a thread as alice, invoke
   `agentDelegate` with `{ threadId, tasks: [{ task: 'Task: whoami', agent: 'auditor', title: 'who' }] }` provided with
   `CurrentInvocation = { participant: { id: 'agent:coordinator', kind: 'agent', onBehalfOf: alice.participant }, scope:
   { thread }, correlationId: 'c' }`; `Queue.take` the recorded chain; assert deep-equal
   `['agent:auditor', `delegation:${thread.id}`, 'agent:coordinator', 'alice']`. Then list the child thread's messages and
   assert the auditor's message `chain?.at(-1)?.id === 'alice'`. Timeout 15_000 like its neighbours (real triggers).
   Before A2: chain is `['agent:auditor', 'delegation:<id>']` — run it once before A2 and paste the failure.
4. In the existing full coordinator test (the one asserting `Summary: apples: 3, pears: 5`), assert the summary
   message's `chain?.at(-1)?.id === 'alice'` (the wake turn runs as the trigger). Before A4: `'agent:coordinator'`.
Check: `pnpm exec vitest run plugins/delegation/test/delegation.test.ts` → pass (rerun alone on a timeout).

## Chunk B — executor 2: refuse forged peer chains, members never climbs a foreign hop

Files: `plugins/federation/src/{participant.ts,server.ts}`, `plugins/federation/test/{security.test.ts,harness.ts,
protocol.test.ts}`, `plugins/members/src/policy.ts`, `plugins/members/test/policy.test.ts`. Independent of A (uses
inline recursion, no new kernel import).

B1. Members: a foreign-attested hop is its own subject. `plugins/members/src/policy.ts:110-111`:

```diff
-/** Rights travel with the person: an agent acting for someone has that person's rights, never more. */
-const subjectOf = (participant: Participant): Participant => (participant.onBehalfOf === undefined ? participant : subjectOf(participant.onBehalfOf))
+/**
+ * Rights travel with the person: an agent acting for someone has that person's rights, never more. A participant
+ * another installation vouches for (`installation` set) stops the walk: only its own key was verified, so a remote
+ * chain can never claim a local member's rights.
+ */
+const subjectOf = (participant: Participant): Participant =>
+  participant.onBehalfOf === undefined || participant.installation !== undefined ? participant : subjectOf(participant.onBehalfOf)
```

Test in `plugins/members/test/policy.test.ts` (it imports `Policy`; check the file head): `Policy.subjectOf({ id:
'did:key:bob', kind: 'human', installation: 'did:key:b', onBehalfOf: { id: 'local', kind: 'human' } }).id ===
'did:key:bob'`; a local `{ id:'agent:x', kind:'agent', onBehalfOf:{ id:'alice', kind:'human' } }` → `'alice'`; a local
agent acting for a remote human with installation → that remote human. Before: first case returns `'local'`.
Check: `pnpm exec vitest run plugins/members/test` → pass (cross-process/serve system tests: rerun alone on timeout).

B2. Federation wire mapping keeps the whole chain and stamps installations. `plugins/federation/src/participant.ts`:
rewrite both functions recursively (bounded by `maxPeerChain = 8`):
- `participantToWire(p, installation)`: `{ id, kind, installation: p.installation ?? installation, ...(p.onBehalfOf ?
  { onBehalfOf: participantToWire(p.onBehalfOf, installation) } : {}) }` — every hop now names an installation.
- `participantFromWire(p)`: same recursion, copying `installation` when present (no truncation).
- New `export const forgedHop = (leaf: FederatedParticipant, local: string): string | undefined`: walk
  `leaf.onBehalfOf`; return a reason when depth > 8 (`'the delegation chain is longer than 8 hops'`), when a hop has no
  `installation` or `installation !== (leaf.installation ?? leaf.id)` (`` `hop ${id} is not vouched for by ${leafInstallation}` ``),
  or when `installation === local` (`'a hop claims this installation'`); else `undefined`.
Test in `plugins/federation/test/protocol.test.ts`: a 3-hop kernel participant with no hop installations →
`participantToWire(p, 'did:b')` then `participantFromWire` keeps 3 hops, each `installation: 'did:b'`. Before: 2 hops,
no installation on hop 2.

B3. Server refuses forged chains. `plugins/federation/src/server.ts` `authenticate`, right after the signature check
(line 131): `const forged = forgedHop(payload.participant, options.installation.did); if (forged !== undefined) return
yield* deny(`${forged}; a peer may only act on behalf of participants of its own installation`)`. (Recovery path in
the text: rule "every message gives a recovery path".)
Tests in `plugins/federation/test/security.test.ts` (copy the first test, line 57):
1. `harness.ts` `participantRef` (line 132): also copy `onBehalfOf` recursively when present (existing tests pass none).
2. `'a forged delegation chain from a peer is refused and writes nothing'`: participant
   `{ ...bob, onBehalfOf: { id: 'local', kind: 'human' } }` → `status === 403`, `deniedReason(response)` includes
   `'not vouched for'`, and the message count is unchanged (use `messageCounts` as the tampered-signature test does).
   Before B3: status 200 and the message stored with `onBehalfOf.id === 'local'`.
3. `'a chain inside the peer installation is kept as provenance'`: `{ ...bob, onBehalfOf: { id: 'carol', kind:
   'human', installation: b.did } }` → 200, decoded message `onBehalfOf` deep-includes `{ id: 'carol', installation: b.did }`.
4. A hop with `installation: a.did` (the host) → 403 `'claims this installation'`.
Check: `pnpm exec vitest run plugins/federation/test` → pass.

## Chunk C — after A is committed (either executor, fresh workspace): show it

Files: `apps/web/src/web/timeline.ts`, `apps/web/test/timeline.test.ts`, `plugins/observability/src/tracing.ts` (+ its
test found by `pnpm exec vitest related plugins/observability/src/tracing.ts --run`), `plugins/threads/README.md`,
`plugins/federation/README.md`, `plugins/members/README.md`, `plugins/triggers/README.md`.

C1. Web: `timeline.ts:122-123`: when the message has a `chain` whose last hop id differs from `input.me` and from the
author, label the author `` `${nameOf(author.id)} for ${nameOf(principal.id)}` `` (principal = `chain.at(-1)`); a
human-authored message with a chain gets the same suffix. No change in `thread-view.ts` (forbidden): it already prints
`author`. Test in `apps/web/test/timeline.test.ts`: a Prose item from `agent:auditor` with chain `[delegation:t, bob]`
and `me: 'alice'` has `author === 'auditor for bob'`; without chain, unchanged. Before: `'auditor'`.
C2. Traces: `tracing.ts:28-31` add `'principal.id': principalOf(invocation.participant).id` only when
`invocation.participant.onBehalfOf !== undefined` (extend `OperationSpanAttributes`). Assert it in the tracing test.
C3. READMEs: threads (Message `chain` field), triggers (`creator`), members (foreign hop rule), federation (chain rule,
the 403 reason). One short paragraph each.
C4. CLI evidence: with the `verify-maocode` skill's scratch instance, `mao messages list --thread <child>` shows
`chain`; save the output next to the feature as the skill says. If not possible, tell the lead (plans/17 entry).

## Done (each executor, in its workspace)

1. Its chunk's `Check:` commands → all pass; each new test shown failing before its fix (paste the failure line).
2. `node --run typecheck` → 0 errors in touched files. `pnpm exec oxlint <files>` → 0 errors;
   `pnpm exec oxfmt <files>`.
3. A only: `node --run sdk:gen` leaves no further diff; `pnpm exec vitest related <changed files> --run` → pass.
4. `node --run lint:unused` → no new knip finding (A exports four symbols; all are imported by A/B/C — if knip flags
   `maxChainDepth`, drop its `export`).

## Traps

1. Load-induced timeouts: delegation/members/federation tests spawn triggers/servers; rerun a timeout alone. Default
   test timeout is 2 s; keep neighbours' `15_000`.
2. `node --run <script>`, never `pnpm run` (`verifyDepsBeforeRun` stalls). `node --run x -- args`.
3. Schema 4.1: recursive codecs need `Schema.suspend` and an explicit `Schema.Codec<T>` annotation (see
   `plugins/federation/src/contracts.ts:19-24`). `Schema.optionalKey` means "absent", not `undefined`: never write
   `chain: undefined`, spread conditionally (exactOptionalPropertyTypes).
4. No `node:*` imports; no `as` casts; arrow functions; no comments restating code.
5. The threads migration list is append-only: never edit `001`–`004`; same for triggers `001`.
6. Do not add the chain to `Kernel.invoke`, spans or logs in the kernel (rule 7). The kernel file is pure helpers.
