import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { type ApprovalMode, approvalsGetMode, approvalsSetMode } from '../src/contracts.ts'
import { approvalsPlugin } from '../src/index.ts'
import { agentIn, alice } from './harness.ts'

const project = 'project-of-the-thread'
const worktree = 'worktree-of-the-thread'

/** Stands in for the processes plugin's operation: the approval policy guards it by id. */
const processesStart = defineOperation({
  id: 'processes.start',
  kind: 'mutation',
  input: Schema.Struct({ command: Schema.String }),
  output: Schema.Struct({ started: Schema.Boolean }),
})
const processes = definePlugin({
  id: 'fixture-processes',
  version: '1.0.0',
  operations: [processesStart],
  setup: Effect.succeed([contribute(processesStart).impl({ name: 'fake', run: () => Effect.succeed({ started: true }) })]),
})

/** What a command-line agent's call to one of our tools says about itself: its thread, and the folder it works in. */
const cliIn = (thread: string, folder?: string): Invocation => ({
  participant: { id: 'mcp:claude-code', kind: 'mcp' },
  scope: folder === undefined ? { thread } : { thread, project: folder },
  correlationId: `cli-${thread}`,
})

interface Modes {
  readonly installation: ApprovalMode
  readonly project?: ApprovalMode
}

const kernelWith = (modes: Modes) =>
  makeKernelWithBus([
    threadsPlugin,
    processes,
    approvalsPlugin({ defaultMode: modes.installation, projects: modes.project === undefined ? {} : { [project]: modes.project } }),
  ])

const scene = <A, E>(modes: Modes, body: (made: { readonly kernel: KernelShape; readonly thread: string }) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const kernel = yield* kernelWith(modes)
    const thread = yield* kernel.invoke(threadsCreate, { title: 'in a project', project }).pipe(withInvocation(alice))
    return yield* body({ kernel, thread: thread.id })
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.scoped, Effect.provide(NodeServices.layer))

const asks = (kernel: KernelShape, as: Invocation) =>
  Effect.map(Effect.exit(kernel.invoke(processesStart, { command: 'serve' }).pipe(withInvocation(as))), exit => {
    if (exit._tag === 'Success') return false
    assert.include(JSON.stringify(exit.cause), 'ApprovalRequired')
    return true
  })

const strict = { installation: 'full-access', project: 'ask' } as const
const loose = { installation: 'ask', project: 'full-access' } as const

describe("the approval mode of a thread's own project", () => {
  it.live("asks for a command-line agent's call that names the thread's worktree", () =>
    scene(strict, ({ kernel, thread }) => Effect.map(asks(kernel, cliIn(thread, worktree)), asked => assert.isTrue(asked))),
  )

  it.live('asks for a call that names the thread only', () =>
    scene(strict, ({ kernel, thread }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* asks(kernel, agentIn(thread)))
        assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, { thread }).pipe(withInvocation(alice)), { mode: 'ask', source: 'project' })
      }),
    ),
  )

  it.live('never lets a command-line agent do more than the installation does', () =>
    scene(loose, ({ kernel, thread }) =>
      Effect.gen(function* () {
        assert.isTrue(yield* asks(kernel, cliIn(thread, project)), 'in the project itself')
        assert.isTrue(yield* asks(kernel, cliIn(thread, worktree)), 'in a worktree')
        assert.isFalse(yield* asks(kernel, agentIn(thread, project)), 'a turn outside a CLI keeps the rule it had')
      }),
    ),
  )

  it.live("stays below the thread's own mode", () =>
    scene(strict, ({ kernel, thread }) =>
      Effect.gen(function* () {
        yield* kernel.invoke(approvalsSetMode, { level: 'thread', id: thread, mode: 'full-access' }).pipe(withInvocation(alice))
        assert.isFalse(yield* asks(kernel, cliIn(thread, worktree)))
      }),
    ),
  )

  it.live('changes nothing for a thread nobody recorded', () =>
    scene(strict, ({ kernel }) => Effect.map(asks(kernel, cliIn('not-a-thread', worktree)), asked => assert.isFalse(asked))),
  )
})
