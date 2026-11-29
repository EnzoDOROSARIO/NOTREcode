import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentContext, agentLoopPlugin, type AgentLoopSettings, agentRun } from '@maocode/agent-loop'
import { contribute, CurrentInvocation, defineOperation, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedTurn } from '@maocode/models'
import { type ModelRequest, modelsInvoke } from '@maocode/models/contracts'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { triggersPlugin } from '@maocode/triggers'
import { human } from '@maocode/kernel-test/invocation'
import { Clock, ConfigProvider, Deferred, Effect, Fiber, FileSystem, Layer, Queue, Ref, Schema, Schedule, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { AgentLoopFailure } from '@maocode/agent-loop/contracts'
import { triggersList } from '@maocode/triggers'
import { agentChildren, agentDelegate } from '../src/index.ts'
import { delegationPlugin, type DelegationOptions } from '../src/plugin.ts'
import { comparePrefixes, describePrefixDiff } from './shared-prefix.ts'

const NoConfig = Schema.Struct({})

const textOf = (request: ModelRequest) => request.messages.map(message => (message.role === 'user' ? message.content : JSON.stringify(message))).join('\n')

/**
 * `worker` calls a fixture tool then answers; the coordinator delegates its tasks and ends its turn. Children run
 * concurrently, so every reply names only what its own request carried.
 */
const router = (request: ModelRequest): ScriptedTurn => {
  if (request.system?.includes('WORKER') === true) {
    if (request.messages.at(-1)?.role === 'tool') return { text: ['counted'] }
    return { toolCalls: [{ name: 'fixture.echo', params: {} }] }
  }
  if (textOf(request).includes('Subagent results')) return { text: ['Summary: done'] }
  // Only a coordinator whose user turn asks for delegation delegates; any other request gets a plain answer.
  if (!textOf(request).includes('Count the apples.')) return { text: ['nothing to delegate'] }
  return {
    toolCalls: [{ name: 'agent_delegate', params: { tasks: [{ task: 'Task: apples', title: 'apples' }] } }],
  }
}

const turns: ReadonlyArray<(request: ModelRequest) => ScriptedTurn> = Array.from({ length: 40 }, () => router)

const echo = defineOperation({
  id: 'fixture.echo',
  kind: 'query',
  description: 'Echoes the task of the thread it runs in.',
  input: Schema.Struct({}),
  output: Schema.Struct({ text: Schema.String }),
})

const echoFixture = definePlugin({
  id: 'fixture-echo',
  version: '1.0.0',
  operations: [echo],
  setup: Effect.succeed([
    contribute(echo).impl({
      name: 'fixture',
      strength: 'default',
      run: () =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          return { text: `thread ${invocation.scope.thread ?? 'none'}` }
        }),
    }),
  ]),
})

interface SessionOptions {
  readonly home: string
  readonly agentLoop?: AgentLoopSettings
  readonly delegation?: DelegationOptions
  readonly plugins?: ReadonlyArray<Plugin<never>>
  /** Serves the virtual `TestClock` instead of the wall clock, so a stagger is asserted exactly. */
  readonly virtualClock?: boolean
}

const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Scope.Scope>) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [
        agentLoopPlugin({
          defaultModel: 'scripted/default',
          ...options.agentLoop,
          agents: options.agentLoop?.agents ?? [
            { id: 'coordinator', systemPrompt: 'COORDINATOR: delegate, then summarize.', tools: ['agent.delegate', 'agent.children'] },
            { id: 'worker', systemPrompt: 'WORKER: do the task and answer briefly.', tools: ['fixture.echo'] },
          ],
        }),
      ],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [...builtinPlugins.filter(entry => entry.id !== 'triggers' && entry.id !== 'delegation'), ...extra],
    plugins: [triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }), delegationPlugin(options.delegation), ...(options.plugins ?? [])],
  })
  const base = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: options.home } })))
  const environment = options.virtualClock === true ? Layer.mergeAll(TestClock.layer(), base) : base
  return use.pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

const alice = human('alice', { correlationId: 'test' })

const scratchHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-spawn-cache-' })
})

/** The outer scope and platform every test needs: a temp home and a runtime both live under it. */
const virtualEffect = <A, E>(effect: Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const startedThread = (title: string, text = 'Count the apples.') =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    return thread.id
  }).pipe(Effect.provideService(CurrentInvocation, alice))

interface DelegateTask {
  readonly task: string
  readonly agent?: string
  readonly title?: string
}

/** One `agent.delegate` call made as the human, the way a coordinator turn would after its model asked for it. */
const delegate = (threadId: string, tasks: readonly [DelegateTask, ...ReadonlyArray<DelegateTask>]) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(agentDelegate, { threadId, tasks })).pipe(Effect.provideService(CurrentInvocation, alice))

/** Records each `models.invoke` request, in the order the provider receives it. */
const requestsPlugin = (requests: Ref.Ref<ReadonlyArray<ModelRequest>>) =>
  definePlugin({
    id: 'fixture-requests',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(modelsInvoke).observe({
        name: 'record',
        tap: event => (event._tag === 'Started' ? Ref.update(requests, kept => [...kept, event.input]) : Effect.void),
      }),
    ]),
  })

/**
 * Resolves once a request the predicate accepts has been observed by `requestsPlugin`: the signal a test waits on
 * instead of sleeping.
 */
const awaitRequest = (requests: Ref.Ref<ReadonlyArray<ModelRequest>>, accept: (request: ModelRequest) => boolean) =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<ModelRequest>()
    const found = (yield* Ref.get(requests)).find(accept)
    if (found !== undefined) return found
    yield* Effect.forkScoped(
      Ref.get(requests).pipe(
        Effect.flatMap(all => {
          const match = all.find(accept)
          // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- polling a Ref the provider fills; the test has no other signal
          return match === undefined ? Effect.sleep('10 millis') : Effect.as(Deferred.succeed(gate, match), null)
        }),
        Effect.repeat(Schedule.recurs(10_000)),
      ),
    )
    return yield* Deferred.await(gate)
  })

const threeTasks = [
  { task: 'Task: apples', agent: 'worker', title: 'apples' },
  { task: 'Task: pears', agent: 'worker', title: 'pears' },
  { task: 'Task: plums', agent: 'worker', title: 'plums' },
] as const

const twoTasks = [
  { task: 'Task: apples', agent: 'worker', title: 'apples' },
  { task: 'Task: pears', agent: 'worker', title: 'pears' },
] as const

const delegateAs = (tasks: Parameters<typeof delegate>[1]) => (threadId: string) => delegate(threadId, tasks)

/** Records the instant of each `agent.run` start (`runId`), on the clock the test provides. */
const startRecorder = (starts: Ref.Ref<ReadonlyArray<number>>) =>
  definePlugin({
    id: 'fixture-start-recorder',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentRun).observe({
        name: 'starts',
        tap: event =>
          event._tag === 'Started' && event.input.runId !== undefined
            ? Effect.flatMap(
                Effect.clockWith(clock => clock.currentTimeMillis),
                now => Ref.update(starts, times => [...times, now]),
              )
            : Effect.void,
      }),
    ]),
  })

/**
 * A second start that refuses, at the `prepare` phase so it fails the call before any run is created: the batch's
 * ordered, fail-fast cleanup is what the test measures (`agentDelegate` reports the failure and stops the batch).
 */
const failingSecondStart = definePlugin({
  id: 'fixture-failing-start',
  version: '1.0.0',
  setup: Effect.sync(() => {
    let starts = 0
    return [
      contribute(agentRun).prepare({
        name: 'fail-second',
        map: input =>
          Effect.suspend(() => {
            if (input.runId === undefined) return Effect.succeed(input)
            starts++
            if (starts !== 2) return Effect.succeed(input)
            return Effect.fail(new AgentLoopFailure({ message: 'the provider refused the start', hint: 'Try the batch again.' }))
          }),
      }),
    ]
  }),
})

/** At each start, records whether the wake trigger existed already: a child that finishes at once must be watched. */
const startWatchesTrigger = (armed: Ref.Ref<ReadonlyArray<{ readonly trigger: boolean; readonly run: string }>>) =>
  definePlugin({
    id: 'fixture-start-watch',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentRun).observe({
        name: 'watched',
        tap: event =>
          event._tag === 'Started' && event.input.runId !== undefined
            ? Effect.gen(function* () {
                const kernel = yield* Kernel
                const listed = yield* kernel.invoke(triggersList, {}).pipe(Effect.orElseSucceed(() => []))
                yield* Ref.update(armed, seen => [...seen, { trigger: listed.some(trigger => trigger.enabled), run: event.input.runId ?? '' }])
              })
            : Effect.void,
      }),
    ]),
  })

/** Waits (on the fiber scheduler, not on the clock) until `read` satisfies `done`. */
const eventually = <A>(read: Effect.Effect<A>, done: (value: A) => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 2_000; attempt++) {
      if (done(yield* read)) return
      yield* Effect.yieldNow
    }
    assert.fail('the condition never held; the effect under test made no progress')
  })

/** A child's request: its lineage names its parent, and that turn is in the conversation, never in the system prompt. */
const isChildRequest = (request: ModelRequest) =>
  (request.system ?? '').includes('started from another thread') ||
  request.messages.some(message => message.role === 'user' && message.content.includes('started from another thread'))

/**
 * Queues the start of each child turn: the queue is fed when `agent.run` is asked for a new run, so a test reads the
 * spacing between two children without waiting on either turn.
 */
const childStarts = (startedAt: Queue.Queue<number>) =>
  definePlugin({
    id: 'fixture-child-starts',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentRun).observe({
        name: 'starts',
        tap: event =>
          event._tag === 'Started' && event.input.runId !== undefined
            ? Effect.flatMap(
                Effect.clockWith(clock => clock.currentTimeMillis),
                now => Queue.offer(startedAt, now),
              )
            : Effect.void,
      }),
    ]),
  })

describe('a child agent request shares the coordinator prefix', () => {
  it.live(
    'a child running the same agent and tools sends the coordinator system prompt and tools byte-identical',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* startedThread('parent')
            const delegated = yield* delegate(thread, [{ task: 'Task: apples', agent: 'worker', title: 'apples' }])
            const child = delegated.children[0]?.threadId ?? ''
            const parentContext = yield* kernel.invoke(agentContext, { threadId: thread, agent: 'worker' })
            const childContext = yield* kernel.invoke(agentContext, { threadId: child, agent: 'worker' })
            assert.strictEqual(parentContext.system, 'WORKER: do the task and answer briefly.', 'a root thread carries no lineage block')
            assert.strictEqual(childContext.system, parentContext.system, 'the system prompt is every byte the same: a child adds nothing to it')
            assert.strictEqual(JSON.stringify(childContext.tools), JSON.stringify(parentContext.tools), 'the tools are the same bytes')
            assert.strictEqual(childContext.prefix.hash, parentContext.prefix.hash, 'a child shares the cacheable prefix, so a cache read serves it')
            assert.strictEqual(parentContext.prefix.ancestors, 0, 'the coordinator is a root')
            assert.strictEqual(childContext.prefix.ancestors, 1, 'the child names one ancestor')
            const lineage = childContext.messages.filter(message => message.role === 'user' && message.content.includes('<thread-lineage>'))
            assert.lengthOf(lineage, 1, 'the lineage rides as one conversation turn after the prefix')
            assert.include(lineage[0]?.role === 'user' ? lineage[0].content : '', 'You are working in a thread started from another thread.')
            assert.include(lineage[0]?.role === 'user' ? lineage[0].content : '', thread, 'it names the coordinator thread')
            assert.notInclude(childContext.system, 'Task: apples', 'the task is not part of the prefix')
            assert.notInclude(lineage[0]?.role === 'user' ? lineage[0].content : '', 'Task: apples', 'nor is it in the lineage block')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    15_000,
  )

  it.live(
    'a child of a child names both ancestors, and its system prompt and tools still match a sibling of the same agent',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const root = yield* startedThread('root')
            const first = yield* delegate(root, [{ task: 'Task: apples', agent: 'worker', title: 'apples' }])
            const child = first.children[0]?.threadId ?? ''
            const second = yield* delegate(child, [{ task: 'Task: pears', agent: 'worker', title: 'pears' }])
            const grandchild = second.children[0]?.threadId ?? ''
            const sibling = yield* delegate(child, [{ task: 'Task: plums', agent: 'worker', title: 'plums' }])
            const other = sibling.children[0]?.threadId ?? ''
            const contexts = yield* Effect.forEach([child, grandchild, other], threadId => kernel.invoke(agentContext, { threadId, agent: 'worker' }))
            const [childContext, grandchildContext, otherContext] = contexts
            assert.strictEqual(grandchildContext?.prefix.ancestors, 2)
            assert.strictEqual(grandchildContext?.system, otherContext?.system, 'siblings with the same agent share the prefix bytes')
            assert.strictEqual(JSON.stringify(grandchildContext?.tools), JSON.stringify(otherContext?.tools))
            assert.strictEqual(grandchildContext?.prefix.hash, otherContext?.prefix.hash)
            assert.strictEqual(childContext?.prefix.ancestors, 1)
            assert.strictEqual(childContext?.prefix.hash, grandchildContext?.prefix.hash, 'a deeper child shares the same cacheable prefix')
            const lineageOf = (context: (typeof contexts)[number] | undefined) =>
              (context?.messages ?? []).flatMap(message => (message.role === 'user' && message.content.includes('<thread-lineage>') ? [message.content] : []))
            assert.include(lineageOf(grandchildContext)[0] ?? '', root, 'the lineage turn names the root')
            assert.notStrictEqual(lineageOf(childContext)[0], lineageOf(grandchildContext)[0], 'each child names its own ancestors, in its own turn')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'a different agent keeps its own prefix: matching never widens a child or its parent',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* startedThread('parent')
            const delegated = yield* delegate(thread, [{ task: 'Task: apples', agent: 'worker', title: 'apples' }])
            const child = delegated.children[0]?.threadId ?? ''
            const coordinator = yield* kernel.invoke(agentContext, { threadId: thread, agent: 'coordinator' })
            const worker = yield* kernel.invoke(agentContext, { threadId: child, agent: 'worker' })
            assert.notStrictEqual(worker.prefix.hash, coordinator.prefix.hash, 'different instructions mean a different prefix')
            assert.notStrictEqual(JSON.stringify(worker.tools), JSON.stringify(coordinator.tools), 'the worker keeps its own tool set')
            assert.notInclude(JSON.stringify(worker.tools), 'agent_delegate', 'the child has no delegation tool of its own')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    15_000,
  )

  it.live(
    'the real serialized requests of a child repeat the coordinator prefix: tools, then its whole system prompt',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const requests = yield* Ref.make<ReadonlyArray<ModelRequest>>([])
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' }, plugins: [requestsPlugin(requests), echoFixture] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* startedThread('parent')
            // The coordinator takes its own turn first: the bytes it really sent are the ones a child should reuse.
            yield* kernel.invoke(agentRun, { threadId: parent, agent: 'worker', wait: true })
            yield* delegate(parent, [{ task: 'Task: apples', agent: 'worker', title: 'apples' }])
            const childRequest = yield* awaitRequest(requests, isChildRequest)
            const parentRequest = (yield* Ref.get(requests)).find(request => request.system === 'WORKER: do the task and answer briefly.')
            assert.isDefined(parentRequest, 'the coordinator request came first')
            const diff = comparePrefixes(parentRequest, childRequest)
            assert.isTrue(diff.toolsEqual, `the tool definitions are the same bytes: ${describePrefixDiff(diff)}`)
            assert.isTrue(diff.systemEqual, `the system prompt is the same bytes: ${describePrefixDiff(diff)}`)
            assert.strictEqual(diff.childTail, '', 'a child appends nothing to the coordinator system prompt')
            const parentTools = new Set((parentRequest?.tools ?? []).map(tool => tool.name))
            assert.isTrue(
              (childRequest.tools ?? []).every(tool => parentTools.has(tool.name)),
              'matching never widened the child: every tool it offers is one the coordinator offers too',
            )
            assert.include(JSON.stringify(childRequest.messages), '<thread-lineage>', 'the child identity rides past the cached prefix')
            assert.notInclude(JSON.stringify(parentRequest?.messages), '<thread-lineage>', 'the coordinator does not carry a child lineage')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    25_000,
  )

  it.live(
    'a child on a different agent is reported as a real difference, never hidden by prefix matching',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const requests = yield* Ref.make<ReadonlyArray<ModelRequest>>([])
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' }, plugins: [requestsPlugin(requests), echoFixture] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* startedThread('parent')
            // The coordinator takes its own turn first, then delegates to its own agent: different instructions, broader tools.
            yield* kernel.invoke(agentRun, { threadId: parent, agent: 'worker', wait: true })
            yield* delegate(parent, [{ task: 'Task: apples', agent: 'coordinator', title: 'apples' }])
            const childRequest = yield* awaitRequest(requests, isChildRequest)
            const parentRequest = (yield* Ref.get(requests)).find(request => request.system === 'WORKER: do the task and answer briefly.')
            assert.isDefined(parentRequest, 'the coordinator request came first')
            const diff = comparePrefixes(parentRequest, childRequest)
            assert.isFalse(diff.toolsEqual, 'a different agent has a different tool set, and the comparison says so')
            assert.isFalse(diff.systemEqual, 'a different agent prompt is a different prefix, never a shorter match')
            assert.isAtMost(diff.systemShared, 60, 'only a prefix of the two headers is shared by accident, never the agent prompt')
            assert.include(JSON.stringify(childRequest.tools), 'agent_delegate')
            assert.notInclude(JSON.stringify(parentRequest?.tools), 'agent_delegate')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    25_000,
  )

  it.live(
    'the exact requests of a child share every byte of its agent prompt and tools before the lineage block',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const requests = yield* Ref.make<ReadonlyArray<ModelRequest>>([])
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' }, plugins: [requestsPlugin(requests), echoFixture] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* startedThread('parent')
            yield* delegate(parent, [{ task: 'Task: apples', agent: 'worker', title: 'apples' }])
            // The child started in the background: its first model call is the signal to compare.
            const childRequest = yield* awaitRequest(requests, isChildRequest)
            // What a root thread of the same agent and tools sends: `agent.context` is the same assembly a turn uses.
            const rootContext = yield* kernel.invoke(agentContext, { threadId: parent, agent: 'worker' })
            assert.strictEqual(JSON.stringify(childRequest.tools), JSON.stringify(rootContext.tools), 'the tool schemas are the same bytes')
            assert.strictEqual(childRequest.system, rootContext.system, 'the child prompt is the root prompt, byte for byte')
            assert.notInclude(childRequest.system ?? '', 'Task: apples', 'the task is never part of the prompt prefix')
            assert.include(JSON.stringify(childRequest.messages), 'Task: apples', 'the child-specific task travels in the messages')
            assert.include(JSON.stringify(childRequest.messages), '<thread-lineage>', 'and its lineage travels past the prefix, in the messages')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    25_000,
  )
})

/**
 * After a batch stopped mid-way, only the child that started is left: the ones it never started hold no `maxChildren`
 * slot, and the started one either reported already or is still watched by the enabled wake trigger.
 */
const startedChildStillReports = (parent: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const triggers = yield* kernel.invoke(triggersList, {})
    const children = yield* kernel.invoke(agentChildren, { threadId: parent }).pipe(Effect.provideService(CurrentInvocation, alice))
    assert.lengthOf(children, 1, 'only the started child is still recorded against the coordinator')
    assert.isTrue(children[0]?.reported === true || triggers[0]?.enabled === true, 'the started child reports through the trigger')
  })

describe('a stagger spaces the children of one batch', () => {
  it.live(
    'two children start `staggerMillis` apart, the first one immediately',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const starts = yield* Queue.unbounded<number>()
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' }, delegation: { staggerMillis: 2_000 }, plugins: [childStarts(starts)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* startedThread('parent')
            const forked = yield* Effect.forkScoped(
              Effect.gen(function* () {
                const delegated = yield* delegate(thread, twoTasks)
                // The second child's first request only happens once the stagger let its run start.
                yield* Effect.forEach(delegated.children, child => kernel.invoke(agentRun, { threadId: child.threadId, wait: true }), { discard: true })
              }).pipe(Effect.provideService(CurrentInvocation, alice)),
            )
            const first = yield* Queue.take(starts)
            const second = yield* Queue.take(starts)
            yield* Fiber.join(forked)
            // Real processes and a live clock: the gap holds the configured spacing between the two starts.
            assert.isAtLeast(second - first, 1_500)
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a singleton never waits for the stagger',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        yield* session(
          { home, agentLoop: { defaultAgent: 'worker' }, delegation: { staggerMillis: 60_000 } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* startedThread('parent')
            const started = yield* Clock.currentTimeMillis
            const delegated = yield* delegate(thread, [{ task: 'Task: apples', agent: 'worker', title: 'apples' }])
            // The child's first model call runs in the background; `wait: true` joins it instead of racing it.
            yield* kernel.invoke(agentRun, { threadId: delegated.children[0]?.threadId ?? '', wait: true })
            const elapsed = (yield* Clock.currentTimeMillis) - started
            assert.isBelow(elapsed, 30_000, 'one child starts at once even with a long stagger configured')
          }).pipe(Effect.provideService(CurrentInvocation, alice)),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  /**
   * A virtual clock, so the spacing is asserted exactly instead of within a tolerance: the batch is forked, the test
   * advances time itself and reads which starts became due at which instant.
   */
  const virtualSession = <A, E>(options: Omit<SessionOptions, 'virtualClock'>, use: Effect.Effect<A, E, Kernel | Scope.Scope>) =>
    session({ ...options, virtualClock: true }, use)

  it.effect(
    'on a virtual clock, child N starts exactly N staggers after the batch began',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const starts = yield* Ref.make<ReadonlyArray<number>>([])
        yield* virtualSession(
          {
            home,
            agentLoop: { defaultAgent: 'worker' },
            delegation: { staggerMillis: 5_000 },
            plugins: [startRecorder(starts), echoFixture],
          },
          Effect.gen(function* () {
            const parent = yield* startedThread('parent')
            const fiber = yield* Effect.forkChild(delegate(parent, threeTasks).pipe(Effect.provideService(CurrentInvocation, alice), Effect.asVoid))
            // The first child starts as the effect runs; the next two are due 5 s and 10 s later, and nothing else.
            yield* eventually(Ref.get(starts), times => times.length === 1)
            const [first] = yield* Ref.get(starts)
            assert.isDefined(first, 'the first child starts at once')
            yield* TestClock.adjust('4 seconds')
            assert.lengthOf(yield* Ref.get(starts), 1, 'still one child four seconds in')
            yield* TestClock.adjust('1 second')
            yield* eventually(Ref.get(starts), times => times.length === 2)
            yield* TestClock.adjust('4 seconds')
            assert.lengthOf(yield* Ref.get(starts), 2, 'still two children nine seconds in')
            yield* TestClock.adjust('1 second')
            yield* eventually(Ref.get(starts), times => times.length === 3)
            yield* Fiber.join(fiber)
            const times = yield* Ref.get(starts)
            assert.deepStrictEqual(
              times.map(at => at - (first ?? 0)),
              [0, 5_000, 10_000],
              'each child starts one stagger after the previous one',
            )
          }),
        )
      }).pipe(virtualEffect),
    // Virtual time: the only wall clock cost is booting the runtime on a temp home.
    20_000,
  )

  it.effect(
    'a cancelled batch stops the wait, keeps watching the started child and frees the slots of the skipped ones',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const starts = yield* Ref.make<ReadonlyArray<number>>([])
        yield* virtualSession(
          {
            home,
            agentLoop: { defaultAgent: 'worker' },
            delegation: { staggerMillis: 30_000, maxChildren: 3 },
            plugins: [startRecorder(starts), echoFixture],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* startedThread('parent')
            const fiber = yield* Effect.forkChild(delegateAs(threeTasks)(parent).pipe(Effect.provideService(CurrentInvocation, alice)))
            yield* eventually(Ref.get(starts), times => times.length === 1)
            const before = yield* kernel.invoke(triggersList, {})
            assert.lengthOf(before, 1, 'the wake trigger exists before any child starts')
            assert.isTrue(before[0]?.enabled ?? false, 'and it is enabled, watching the batch')
            // The batch is between two starts: the interrupt cuts the wait instead of letting it run to the next child.
            yield* Fiber.interrupt(fiber)
            assert.lengthOf(yield* Ref.get(starts), 1, 'the children the interrupt skipped never started')
            yield* startedChildStillReports(parent)
            const next = yield* delegate(parent, [{ task: 'Task: figs', agent: 'worker', title: 'figs' }])
            assert.lengthOf(next.children, 1, 'the coordinator can delegate again')
          }),
        )
      }).pipe(virtualEffect),
    20_000,
  )

  it.effect(
    'a failed start orders the cleanup: the trigger keeps only the started child and the call fails without waiting out the batch',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const starts = yield* Ref.make<ReadonlyArray<number>>([])
        yield* virtualSession(
          {
            home,
            agentLoop: { defaultAgent: 'worker' },
            delegation: { staggerMillis: 30_000 },
            plugins: [startRecorder(starts), failingSecondStart],
          },
          Effect.gen(function* () {
            const parent = yield* startedThread('parent')
            // The first start succeeds; the second refuses, so the third task is never attempted and nothing sleeps again.
            const fiber = yield* Effect.forkChild(delegateAs(threeTasks)(parent).pipe(Effect.provideService(CurrentInvocation, alice), Effect.exit))
            yield* eventually(Ref.get(starts), times => times.length === 1)
            // Let the batch reach the second start, the one that refuses: a stagger at a time, since the batch may still be
            // recording the first start when the clock first moves.
            yield* TestClock.adjust('30 seconds').pipe(Effect.andThen(Effect.yieldNow), Effect.repeat({ until: () => fiber.pollUnsafe() !== undefined }))
            const exit = yield* Fiber.join(fiber)
            assert.strictEqual(exit._tag, 'Failure', 'the failed start fails the whole delegate call')
            assert.lengthOf(yield* Ref.get(starts), 1, 'only the first child started; the refused one never did, nor the third')
            yield* startedChildStillReports(parent)
          }),
        )
      }).pipe(virtualEffect),
    20_000,
  )

  it.effect(
    'the default stagger spaces a batch out of the box, and still never delays a singleton',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const starts = yield* Ref.make<ReadonlyArray<number>>([])
        yield* virtualSession(
          // No `staggerMillis`: the plugin's own default decides.
          { home, agentLoop: { defaultAgent: 'worker' }, plugins: [startRecorder(starts), echoFixture] },
          Effect.gen(function* () {
            const parent = yield* startedThread('parent')
            const fiber = yield* Effect.forkChild(delegateAs(twoTasks)(parent).pipe(Effect.provideService(CurrentInvocation, alice)))
            yield* eventually(Ref.get(starts), times => times.length === 1)
            const [first] = yield* Ref.get(starts)
            // A singleton never waits: the first child starts at the instant the batch begins.
            assert.isDefined(first)
            // The default is a few seconds, so the second child is not due yet one second in, and is two seconds later.
            yield* TestClock.adjust('1 second')
            assert.lengthOf(yield* Ref.get(starts), 1, 'the default spacing keeps the second child waiting')
            yield* TestClock.adjust('2 seconds')
            yield* Fiber.join(fiber)
            const times = yield* Ref.get(starts)
            assert.lengthOf(times, 2)
            assert.isAtLeast((times[1] ?? 0) - (times[0] ?? 0), 3_000, 'the default spaces a batch by three seconds, so the second call reads the warm prefix')
            assert.strictEqual((times[1] ?? 0) - (times[0] ?? 0), 3_000, 'exactly the default spacing, not a long pause')
          }),
        )
      }).pipe(virtualEffect),
    20_000,
  )

  it.effect(
    'a child that finishes at once still wakes the coordinator: the trigger exists before the first start',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome
        const armed = yield* Ref.make<ReadonlyArray<{ readonly trigger: boolean; readonly run: string }>>([])
        yield* virtualSession(
          {
            home,
            agentLoop: { defaultAgent: 'worker' },
            delegation: { staggerMillis: 1_000 },
            plugins: [startWatchesTrigger(armed)],
          },
          Effect.gen(function* () {
            const parent = yield* startedThread('parent')
            // The observer sees each start, and asks the triggers plugin whether the wake trigger already exists.
            const fiber = yield* Effect.forkChild(delegateAs(twoTasks)(parent).pipe(Effect.provideService(CurrentInvocation, alice)))
            yield* eventually(Ref.get(armed), seen => seen.length === 1)
            // The second child is due one stagger later; advancing virtual time lets the batch finish.
            yield* TestClock.adjust('5 seconds')
            yield* Fiber.join(fiber)
            const observed = yield* Ref.get(armed)
            assert.isNotEmpty(observed)
            assert.isTrue(
              observed.every(entry => entry.trigger),
              'every child started with its wake trigger already created, so a fast one cannot finish unwatched',
            )
          }),
        )
      }).pipe(virtualEffect),
    20_000,
  )
})
