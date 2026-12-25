import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ConfigResolveFailed, configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate, threadsFork, threadsLink } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { shellKill } from '../src/contracts.ts'
import { approvalsPlugin } from '../src/index.ts'
import { agentIn, alice } from './harness.ts'

/** What a person set per thread, read at each call as the runtime reads a thread's document. */
const settingsOf = (set: ReadonlyMap<string, boolean | 'damaged'>) =>
  definePlugin({
    id: 'fixture-settings',
    version: '1.0.0',
    operations: [configResolve],
    setup: Effect.succeed([
      contribute(configResolve).impl({
        name: 'threads',
        run: input => {
          const own = input.key === 'approvals.onlyReads' && input.threadId !== undefined ? set.get(input.threadId) : undefined
          if (own === 'damaged') return Effect.fail(new ConfigResolveFailed({ key: input.key, message: 'the document is damaged', hint: 'restore it' }))

          return Effect.succeed({
            key: input.key,
            value: own ?? false,
            source: own === undefined ? ('default' as const) : ('thread' as const),
            apply: 'live' as const,
            threadScoped: true,
          })
        },
      }),
    ]),
  })

/** Stands in for the tool a write goes through: the approval guard refuses it by id before any implementation runs. */
const stop = definePlugin({
  id: 'fixture-stop',
  version: '1.0.0',
  operations: [shellKill],
  setup: Effect.succeed([
    contribute(shellKill).impl({
      name: 'fake',
      run: input =>
        Effect.succeed({
          jobId: input.jobId,
          command: 'job',
          status: 'killed' as const,
          exitCode: null,
          stdout: '',
          stderr: '',
          stdoutDropped: 0,
          stderrDropped: 0,
        }),
    }),
  ]),
})

const scene = <A, E>(
  body: (made: { readonly kernel: KernelShape; readonly set: Map<string, boolean | 'damaged'>; readonly lead: string }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const set = new Map<string, boolean | 'damaged'>()
    const kernel = yield* makeKernelWithBus([threadsPlugin, settingsOf(set), stop, approvalsPlugin({ defaultMode: 'full-access' })])
    const lead = yield* kernel.invoke(threadsCreate, { title: 'lead' }).pipe(withInvocation(alice))
    return yield* body({ kernel, set, lead: lead.id })
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.scoped, Effect.provide(NodeServices.layer))

const startedBy = (kernel: KernelShape, parent: string) =>
  Effect.map(kernel.invoke(threadsCreate, { title: 'sub' }).pipe(withInvocation(agentIn(parent))), thread => thread.id)

/** What an agent's change in the thread meets: nothing, or the reason it was refused with. */
const refusalIn = (kernel: KernelShape, thread: string) =>
  Effect.map(Effect.result(kernel.invoke(shellKill, { jobId: 'job' }).pipe(withInvocation(agentIn(thread)))), result => {
    if (result._tag === 'Success') return undefined
    return result.failure._tag === 'OperationDenied' ? result.failure.reason : assert.fail(`expected OperationDenied, got ${result.failure._tag}`)
  })

describe('a thread below one that only reads', () => {
  it.live('is held at its next change, on every level, and gets back what it had when the one above may write', () =>
    scene(({ kernel, set, lead }) =>
      Effect.gen(function* () {
        const child = yield* startedBy(kernel, lead)
        const grandchild = yield* startedBy(kernel, child)
        const kept = yield* startedBy(kernel, lead)
        const side = yield* kernel.invoke(threadsCreate, { title: 'side chat' }).pipe(withInvocation(alice))
        yield* kernel.invoke(threadsLink, { threadId: side.id, parentId: lead, kind: 'side-chat' }).pipe(withInvocation(alice))
        set.set(kept, true)
        for (const thread of [lead, child, grandchild, side.id]) assert.isUndefined(yield* refusalIn(kernel, thread))

        set.set(lead, true)
        for (const thread of [child, grandchild, side.id, kept]) assert.include((yield* refusalIn(kernel, thread)) ?? '', 'this thread only reads')
        assert.include((yield* refusalIn(kernel, grandchild)) ?? '', `false --thread ${lead}`, 'the way out names the thread that decides')

        set.set(lead, false)
        for (const thread of [lead, child, grandchild, side.id]) assert.isUndefined(yield* refusalIn(kernel, thread))
        assert.include((yield* refusalIn(kernel, kept)) ?? '', `false --thread ${kept}`, 'a person set this one itself')
      }),
    ),
  )

  it.live('is held although it was once allowed to write itself, and does not hold the thread above it', () =>
    scene(({ kernel, set, lead }) =>
      Effect.gen(function* () {
        const child = yield* startedBy(kernel, lead)
        set.set(child, false)
        set.set(lead, true)
        assert.isDefined(yield* refusalIn(kernel, child))
        set.set(lead, false)
        set.set(child, true)
        assert.isUndefined(yield* refusalIn(kernel, lead))
      }),
    ),
  )

  it.live('is a person’s to let write when it is a copy, with the threads started from that copy', () =>
    scene(({ kernel, set, lead }) =>
      Effect.gen(function* () {
        const fork = yield* kernel.invoke(threadsFork, { threadId: lead }).pipe(withInvocation(alice))
        const below = yield* startedBy(kernel, fork.id)
        set.set(lead, true)
        assert.isDefined(yield* refusalIn(kernel, fork.id))
        assert.isDefined(yield* refusalIn(kernel, below))
        set.set(fork.id, false)
        assert.isUndefined(yield* refusalIn(kernel, fork.id))
        assert.isUndefined(yield* refusalIn(kernel, below))
      }),
    ),
  )

  it.live('is refused while the settings of a thread above it cannot be read, and says which', () =>
    scene(({ kernel, set, lead }) =>
      Effect.gen(function* () {
        const grandchild = yield* startedBy(kernel, yield* startedBy(kernel, lead))
        set.set(lead, 'damaged')
        const reason = (yield* refusalIn(kernel, grandchild)) ?? ''
        assert.include(reason, 'could not be read')
        assert.include(reason, `--thread ${lead}`)
      }),
    ),
  )
})
