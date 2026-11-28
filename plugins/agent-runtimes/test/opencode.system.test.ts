import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentInterrupt, agentRun, agentsList } from '@maocode/agent-loop'
import { contribute, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { usageReport } from '@maocode/observability'
import type { RuntimeServices } from '@maocode/runtime'
import { runsGet, runsWatch } from '@maocode/runs'
import { messagesList, messagesSend, messagesWatch, threadsCreate, type Message, type MessagePart } from '@maocode/threads/contracts'
import { approvalsPlugin } from '@maocode/tools-core'
import { Deferred, Effect, Fiber, type Scope, Stream } from 'effect'
import { agentExternalAccount, sessionMarkerKind } from '../src/index.ts'
import { scratch, session, type RuntimeMode } from './harness.ts'

/**
 * One fake OpenCode process per turn, in the thread workspace: the claims are process spawning, its JSON stream, runs.
 * The budget covers a shared worker under load, not the turn itself: each test boots a kernel and a SQLite database
 * before its CLI answers.
 */
const spawns = (count: number) => 15_000 + count * 5_000

/** Every test needs the real platform for temp directories and SQLite, plus the fake CLI processes. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const threadWith = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'opencode task' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    return thread.id
  })

const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => page.messages))

const partsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<MessagePart> => messages.flatMap(message => message.parts)

const textOf = (messages: ReadonlyArray<Message>) =>
  partsOf(messages)
    .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
    .join('\n')

const findPart = <A extends MessagePart['_tag']>(messages: ReadonlyArray<Message>, tag: A) =>
  partsOf(messages).find((part): part is Extract<MessagePart, { readonly _tag: A }> => part._tag === tag)

const sessionMarkers = (messages: ReadonlyArray<Message>) =>
  partsOf(messages).flatMap(part =>
    part._tag === 'Extension' && part.kind === sessionMarkerKind && typeof part.data === 'object' && part.data !== null && 'sessionId' in part.data
      ? [String(part.data.sessionId)]
      : [],
  )

const detailOf = (runId: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(runsGet, { runId }))

/** The profile one account's CLI runs in: its own XDG directories, so two accounts never share a session or a login. */
const accountIn = (profileDir: string) =>
  definePlugin({
    id: 'test-opencode-account',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'opencode-account',
        strength: 'normal',
        run: () =>
          Effect.succeed({
            account: 'opencode-go-alex',
            environment: {
              XDG_CONFIG_HOME: `${profileDir}/config`,
              XDG_DATA_HOME: `${profileDir}/data`,
              XDG_CACHE_HOME: `${profileDir}/cache`,
              XDG_STATE_HOME: `${profileDir}/state`,
            },
          }),
      }),
    ]),
  })

interface Scratch {
  readonly home: string
  readonly workspace: string
  readonly fakeOpencode: string
}

const withOpencode = (
  mode: RuntimeMode,
  use: (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>,
  options: {
    readonly account?: (dirs: Scratch) => ReadonlyArray<ReturnType<typeof accountIn>>
    readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  } = {},
) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* session({ ...dirs, mode, plugins: [...(options.plugins ?? []), ...(options.account?.(dirs) ?? [])] }, use(dirs))
  })

describe.concurrent('opencode run --format json', () => {
  live(
    'runs in the thread workspace (PWD included), posts text, reasoning and tool messages, records usage and the session',
    () =>
      withOpencode('opencode', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          assert.isTrue(started.started)
          assert.strictEqual(started.state, 'completed')
          assert.strictEqual((yield* detailOf(started.runId)).kind, 'agent.external.opencode')

          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          // opencode starts in `process.env.PWD` when it is set, not in the process cwd: the runtime must point it here.
          assert.include(text, `prompt:read the readme session:none dir:${dirs.workspace}`)
          // A thread that asks for approval never lets the CLI auto-approve its own tool asks.
          assert.include(text, 'auto:false')
          assert.include(text, 'done')
          const reasoning = partsOf(messages).find(part => part._tag === 'Extension' && part.kind === 'agent.reasoning')
          assert.deepInclude(reasoning, { _tag: 'Extension', kind: 'agent.reasoning', data: { text: 'weighing the request' } })
          assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'call-1', tool: 'bash', input: { command: 'ls' } })
          assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
            _tag: 'ToolResult',
            callId: 'call-1',
            output: { output: 'README.md', error: null },
            isError: false,
          })
          assert.deepStrictEqual(sessionMarkers(messages), ['ses-1'])

          const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
          assert.deepInclude(
            usage.groups.find(entry => entry.key === 'opencode'),
            {
              calls: 1,
              inputTokens: 120,
              cachedTokens: 20,
              outputTokens: 30,
              costMicros: 12_300,
            },
          )

          assert.include(
            (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
            'opencode',
          )
          const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true }))
          assert.strictEqual(empty._tag, 'NothingToRun')
        }),
      ),
    spawns(1),
  )

  live(
    'resumes the CLI session on the next turn and sends only the new messages',
    () =>
      withOpencode('opencode', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, 'prompt:first session:none')
          assert.include(text, 'prompt:second session:ses-1')
          assert.deepStrictEqual(sessionMarkers(messages), ['ses-1'], 'the session marker is written once, not per turn')
        }),
      ),
    spawns(2),
  )

  live(
    'passes --auto when the thread approval mode is full-access',
    () =>
      withOpencode(
        'opencode',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'auto:true')
          }),
        { plugins: [approvalsPlugin({ defaultMode: 'full-access' })] },
      ),
    spawns(2),
  )

  live(
    'runs the turn in the account profile it was leased, so two accounts never share an OpenCode session',
    () =>
      withOpencode(
        'opencode',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), `profile:${dirs.home}/opencode-go-alex/config`)
            assert.deepInclude((yield* detailOf(started.runId)).output, { account: 'opencode-go-alex' })
          }),
        { account: dirs => [accountIn(`${dirs.home}/opencode-go-alex`)] },
      ),
    spawns(1),
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withOpencode('opencode-hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode' })
          assert.isTrue(started.started)
          const working = yield* Deferred.make<void>()
          // The watch subscribes after the run starts, so a message the CLI already wrote arrives in its snapshot, not
          // as a delta: both say the CLI is awake.
          const saysWorking = (messages: ReadonlyArray<Message>) =>
            messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text.includes('working')))
          const watch = yield* Effect.forkChild(
            kernel
              .stream(messagesWatch, { thread: threadId })
              .pipe(
                Stream.runForEach(event =>
                  saysWorking(event._tag === 'Delta' ? [event.message] : event.messages) ? Deferred.succeed(working, undefined) : Effect.void,
                ),
              ),
            { startImmediately: true },
          )
          yield* Deferred.await(working)
          yield* Fiber.interrupt(watch)
          yield* kernel.invoke(agentInterrupt, { runId: started.runId })
          const cancelled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'cancelled'),
            Stream.take(1),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(cancelled._tag === 'Some', 'the interrupted run reached cancelled')
        }),
      ),
    spawns(1) + 5_000,
  )

  live(
    'an error line fails the run with the CLI message, which is what the account fallback reads',
    () =>
      withOpencode('opencode', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('usage-limit please')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode' })
          const failed = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'failed'),
            Stream.take(1),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(failed._tag === 'Some', 'the run failed instead of completing on the error line')
          assert.include((yield* detailOf(started.runId)).reason ?? '', 'OpenCode Go usage limit reached')
        }),
      ),
    spawns(1),
  )
})
