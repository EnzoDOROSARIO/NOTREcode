import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsCreate, threadsLink } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
import { type AgentWriter, agentOnlyReads, agentWriters } from '../src/only-reads-contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * Who may read what `agent.onlyReads` answers. The whole runtime is booted, so the members plugin's own decision counts:
 * an organization makes membership enforced, `local` owns the installation and `bob` is a member of it.
 */
const as = (id: string) => withInvocation({ participant: { id, kind: 'human' }, scope: {}, correlationId: `test-${id}` })
const owner = as('local')

/** Agents a runtime started earlier: one row for each command left running. */
const leftRunning = (rows: Ref.Ref<ReadonlyArray<AgentWriter>>) =>
  definePlugin({
    id: 'fixture-left-running',
    version: '1.0.0',
    operations: [],
    setup: Effect.succeed([contribute(agentWriters).finalize({ name: 'fixture', map: others => Effect.map(Ref.get(rows), own => [...others, ...own]) })]),
  })

describe('who may read which agents can still change files', () => {
  it.live(
    'needs the right to read the thread, and counts an agent in a thread the caller may not read without its title or label',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const rows = yield* Ref.make<ReadonlyArray<AgentWriter>>([])
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            plugins: [leftRunning(rows)],
            agentLoop: { defaultModel: 'scripted/default' },
            turns: [],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invokeEncoded('orgs.create', { id: 'acme', name: 'Acme' }).pipe(owner)
            yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'bob', role: 'member' }).pipe(owner)
            const lead = yield* kernel.invoke(threadsCreate, { title: 'lead' }).pipe(owner)
            const below = yield* kernel.invoke(threadsCreate, { title: 'below' }).pipe(owner)
            yield* kernel.invoke(threadsLink, { threadId: below.id, parentId: lead.id, kind: 'delegation' }).pipe(owner)
            yield* kernel.invokeEncoded('threads.unshare', { thread: below.id }).pipe(owner)
            yield* kernel.invoke(configSet, { key: 'approvals.onlyReads', value: true, scope: 'thread', thread: lead.id }).pipe(owner)
            const row = (threadId: string, startedAt: number, label: string): AgentWriter => ({
              runId: `run-${threadId}`,
              threadId,
              agent: 'cli',
              kind: 'background',
              startedAt,
              label,
            })
            yield* Ref.set(rows, [row(lead.id, 1, 'pnpm build'), row(below.id, 2, 'pnpm deploy')])
            const report = (threadId: string) => kernel.invoke(agentOnlyReads, { threadId })
            const shown = (answer: typeof agentOnlyReads.output.Type) => answer.writers.map(each => [each.threadId, each.title, each.label])

            assert.deepStrictEqual(shown(yield* report(lead.id).pipe(owner)), [
              [lead.id, 'lead', 'pnpm build'],
              [below.id, 'below', 'pnpm deploy'],
            ])
            const bobs = yield* report(lead.id).pipe(as('bob'))
            assert.strictEqual(bobs.state, 'pending')
            assert.deepStrictEqual(shown(bobs), [
              [lead.id, 'lead', 'pnpm build'],
              [below.id, null, null],
            ])

            // A member without the right on one thread, and a person outside the organization.
            const outcomes = yield* Effect.all({
              memberElsewhere: Effect.exit(report(below.id).pipe(as('bob'))),
              outsider: Effect.exit(report(lead.id).pipe(as('carol'))),
            })
            assert.deepStrictEqual([outcomes.memberElsewhere._tag, outcomes.outsider._tag], ['Failure', 'Failure'])
            const refusal = yield* Effect.flip(report(below.id).pipe(as('bob')))
            assert.strictEqual(refusal._tag, 'OperationDenied')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The whole runtime boots on a scratch home (config, SQLite, every built-in): above the 10 s default.
    30_000,
  )
})
