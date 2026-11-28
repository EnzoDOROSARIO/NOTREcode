import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentInterrupt, agentRun, agentsList } from '@maocode/agent-loop'
import { contribute, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { usageReport } from '@maocode/observability'
import type { RuntimeServices } from '@maocode/runtime'
import { runsGet, runsWatch } from '@maocode/runs'
import { messagesList, messagesSend, messagesWatch, threadsCreate, type Message, type MessagePart } from '@maocode/threads/contracts'
import { approvalsPlugin } from '@maocode/tools-core'
import { Deferred, Effect, Fiber, FileSystem, type Scope, Stream } from 'effect'
import { agentExternalAccount, sessionMarkerKind } from '../src/index.ts'
import { scratch, session, type RuntimeMode } from './harness.ts'

/**
 * One fake Copilot process per turn, in the thread workspace: the claims are process spawning, its JSON stream, runs.
 * The budget covers a shared worker under load, not the turn itself: each test boots a kernel and a SQLite database
 * before its CLI answers, and the same file runs a turn in well under a second on an idle machine.
 */
const spawns = (count: number) => 15_000 + count * 5_000

/** Every test needs the real platform for temp directories and SQLite, plus the fake CLI processes. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const threadWith = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'copilot task' })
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

/** The profile one account's CLI runs in: its own `COPILOT_HOME`, so two accounts never share a login or a session. */
const accountIn = (profileDir: string) =>
  definePlugin({
    id: 'test-copilot-account',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'copilot-account',
        strength: 'normal',
        run: () => Effect.succeed({ account: 'copilot-alex', environment: { COPILOT_HOME: profileDir } }),
      }),
    ]),
  })

interface Scratch {
  readonly home: string
  readonly workspace: string
  readonly fakeCopilot: string
}

const withCopilot = (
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

describe.concurrent('copilot -p --output-format json', () => {
  live(
    'runs in the thread workspace in the leased profile, posts text, reasoning and tool messages, records usage and the session',
    () =>
      withCopilot(
        'copilot',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
            assert.isTrue(started.started)
            assert.strictEqual(started.state, 'completed')
            assert.strictEqual((yield* detailOf(started.runId)).kind, 'agent.external.copilot')

            const messages = yield* messagesOf(threadId)
            const text = textOf(messages)
            assert.include(text, 'prompt:read the readme resume:none')
            // The CLI ran in the thread's workspace root: the real path, as a child's `process.cwd()` reports it.
            assert.include(text, `cwd:${yield* fs.realPath(dirs.workspace)}`)
            // The same directory in PWD: a CLI that reads it instead of its own cwd must not start in the server's.
            assert.include(text, `pwd:${dirs.workspace}`)
            // The account's `COPILOT_HOME`, not the server's own login.
            assert.include(text, `profile:${dirs.home}/copilot-alex`)
            // The default approval mode asks, so Copilot never gets its blanket tool approval.
            assert.include(text, 'allowAll:false')
            assert.include(text, 'done')

            const reasoning = partsOf(messages).find(part => part._tag === 'Extension' && part.kind === 'agent.reasoning')
            assert.deepInclude(reasoning, { _tag: 'Extension', kind: 'agent.reasoning', data: { text: 'weighing the request' } })
            assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'call-1', tool: 'shell', input: { command: 'ls' } })
            assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
              _tag: 'ToolResult',
              callId: 'call-1',
              output: { content: 'README.md', error: null },
              isError: false,
            })
            assert.deepStrictEqual(sessionMarkers(messages), ['sess-1'])

            const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
            assert.deepInclude(
              usage.groups.find(entry => entry.key === 'gpt-5'),
              {
                calls: 1,
                inputTokens: 120,
                cachedTokens: 20,
                outputTokens: 30,
                costMicros: 0,
              },
            )

            assert.include(
              (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
              'copilot',
            )
            const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true }))
            assert.strictEqual(empty._tag, 'NothingToRun')
          }),
        { account: dirs => [accountIn(`${dirs.home}/copilot-alex`)] },
      ),
    spawns(1),
  )

  live(
    'resumes the CLI session on the next turn and sends only the new messages',
    () =>
      withCopilot('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, 'prompt:first resume:none')
          assert.include(text, 'prompt:second resume:sess-1')
          assert.deepStrictEqual(sessionMarkers(messages), ['sess-1'], 'the session marker is written once, not per turn')
        }),
      ),
    spawns(2),
  )

  live(
    'allows every tool (--allow-all-tools) only when the thread approval mode is full-access',
    () =>
      withCopilot(
        'copilot',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('needs-a-tool please')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'allowAll:true')
          }),
        { plugins: [approvalsPlugin({ defaultMode: 'full-access' })] },
      ),
    spawns(2),
  )

  live(
    'refuses a turn that needs a tool while the mode asks, and the reason names the approval-mode switch',
    () =>
      withCopilot('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('needs-a-tool please')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          assert.strictEqual(started.state, 'failed')
          const reason = (yield* detailOf(started.runId)).reason ?? ''
          assert.include(reason, 'permission: Permission denied')
          assert.include(reason, 'not in full-access mode')
          assert.include(reason, 'approvals.setMode')
        }),
      ),
    spawns(1),
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withCopilot('copilot-hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot' })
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
    'a quota refusal fails the run with the CLI message, which is what the account fallback reads',
    () =>
      withCopilot('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('usage-limit please')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          assert.strictEqual(started.state, 'failed')
          assert.include((yield* detailOf(started.runId)).reason ?? '', 'quota: You have exceeded your quota.')
        }),
      ),
    spawns(1),
  )
})
