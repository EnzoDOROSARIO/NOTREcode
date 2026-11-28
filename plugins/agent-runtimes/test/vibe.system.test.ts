import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentEvents, agentInterrupt, agentRun, agentsList } from '@maocode/agent-loop'
import { contribute, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { usageReport } from '@maocode/observability'
import type { RuntimeServices } from '@maocode/runtime'
import { runsGet, runsWatch } from '@maocode/runs'
import { messagesList, messagesSend, messagesWatch, threadsCreate, type Message, type MessagePart } from '@maocode/threads/contracts'
import { approvalsPlugin } from '@maocode/tools-core'
import { Deferred, Effect, Fiber, FileSystem, type Scope, Stream } from 'effect'
import { agentExternalAccount, agentExternalAccountFailed, sessionMarkerKind, vibeDefaultModel } from '../src/index.ts'
import { scratch, session, type RuntimeMode } from './harness.ts'

/**
 * One fake Vibe process per turn, in the thread workspace: the claims are process spawning, its entry stream, runs. The
 * budget covers a shared worker under load, not the turn itself: each test boots a kernel and a SQLite database before
 * its CLI answers.
 */
const spawns = (count: number) => 15_000 + count * 5_000

/** Every test needs the real platform for temp directories and SQLite, plus the fake CLI processes. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const threadWith = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'vibe task' })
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

/** The profile one account's CLI runs in: its own `VIBE_HOME`, so two accounts never share a login or a session. */
const accountIn = (profileDir: string) =>
  definePlugin({
    id: 'test-vibe-account',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'vibe-account',
        strength: 'normal',
        run: () =>
          Effect.succeed({ account: 'vibe-alex', environment: { VIBE_HOME: profileDir, MISTRAL_API_KEY: 'synthetic-key', VIBE_CLI_OIDC_ENABLED: '0' } }),
      }),
    ]),
  })

/** What ai-accounts registers next to the router: a refusal is recorded, and nothing else is tried here. */
const refusals = () =>
  definePlugin({
    id: 'test-vibe-account-refusals',
    version: '1.0.0',
    operations: [agentExternalAccountFailed],
    setup: Effect.succeed([
      contribute(agentExternalAccountFailed).impl({
        name: 'vibe-account-refusals',
        strength: 'normal',
        run: () => Effect.succeed({ retry: false }),
      }),
    ]),
  })

interface Scratch {
  readonly home: string
  readonly workspace: string
  readonly fakeVibe: string
}

const withVibe = (
  mode: RuntimeMode,
  use: (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>,
  options: {
    readonly auth?: 'cli' | 'oidc'
    readonly account?: (dirs: Scratch) => ReadonlyArray<ReturnType<typeof accountIn>>
    readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  } = {},
) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* session({ ...dirs, mode, vibeAuth: options.auth ?? 'cli', plugins: [...(options.plugins ?? []), ...(options.account?.(dirs) ?? [])] }, use(dirs))
  })

describe.concurrent('vibe -p --output streaming', () => {
  live(
    'oidc mode forces subscription authentication for the fake CLI',
    () =>
      withVibe(
        'vibe',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('hello')
            yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
            assert.include(textOf(yield* messagesOf(threadId)), 'oidc:true inheritedMistralKey:false')
          }),
        { auth: 'oidc', account: dirs => [accountIn(`${dirs.home}/vibe-alex`)] },
      ),
    30_000,
  )

  live(
    'publishes tool progress to the live agent event stream',
    () =>
      withVibe('vibe', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          const progress = yield* Effect.forkChild(
            kernel.stream(agentEvents, { threadId }).pipe(
              Stream.filter(event => event._tag === 'ToolCalled'),
              Stream.runHead,
              Effect.timeoutOption('5 seconds'),
            ),
            { startImmediately: true },
          )
          const run = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
          assert.strictEqual(run.state, 'completed')
          const event = yield* Fiber.join(progress)
          assert.strictEqual(event._tag, 'Some')
          if (event._tag === 'Some') assert.strictEqual(event.value._tag, 'Some')
        }),
      ),
    30_000,
  )

  live(
    'runs in the thread workspace in the leased profile, posts text, reasoning and the tool pair, reads the session and the usage from its report, and asks for DeepSeek V4.1 Flash',
    () =>
      withVibe(
        'vibe',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
            assert.isTrue(started.started)
            assert.strictEqual(started.state, 'completed')
            assert.strictEqual((yield* detailOf(started.runId)).kind, 'agent.external.vibe')

            const messages = yield* messagesOf(threadId)
            const text = textOf(messages)
            assert.include(text, `prompt:read the readme resume:none model:${vibeDefaultModel}`)
            // The CLI ran in the thread's workspace root, and PWD names it too.
            assert.include(text, `cwd:${yield* fs.realPath(dirs.workspace)}`)
            assert.include(text, `pwd:${dirs.workspace}`)
            // The account's `VIBE_HOME`, not the server's own login.
            assert.include(text, `profile:${dirs.home}/vibe-alex`)
            assert.include(text, 'oidc:false inheritedMistralKey:true output:streaming export:true')
            // The default approval mode asks, so Vibe never gets its blanket tool approval.
            assert.include(text, 'autoApprove:false')
            assert.include(text, 'done')

            const reasoning = partsOf(messages).find(part => part._tag === 'Extension' && part.kind === 'agent.reasoning')
            assert.deepInclude(reasoning, { _tag: 'Extension', kind: 'agent.reasoning', data: { text: 'weighing the request' } })
            assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'call-1', tool: 'bash', input: { command: 'ls' } })
            assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
              _tag: 'ToolResult',
              callId: 'call-1',
              output: { output: { stdout: 'README.md' }, error: null },
              isError: false,
            })
            // The entry stream names no session: the marker comes from `export.json`.
            assert.deepStrictEqual(sessionMarkers(messages), ['vibe-sess-1'])

            const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
            assert.deepInclude(
              usage.groups.find(entry => entry.key === vibeDefaultModel),
              { calls: 1, inputTokens: 100, cachedTokens: 10, outputTokens: 20, costMicros: 1200 },
            )

            assert.include(
              (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
              'vibe',
            )
            const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true }))
            assert.strictEqual(empty._tag, 'NothingToRun')
          }),
        { account: dirs => [accountIn(`${dirs.home}/vibe-alex`)] },
      ),
    spawns(1),
  )

  live(
    'resumes the session its report named, asks for no model on it, and sends only the new messages',
    () =>
      withVibe('vibe', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, `prompt:first resume:none model:${vibeDefaultModel}`)
          // Vibe refuses `--model` on a resumed session: its model is the one the session already ran.
          assert.include(text, 'prompt:second resume:vibe-sess-1 model:none')
          assert.deepStrictEqual(sessionMarkers(messages), ['vibe-sess-1'], 'the session marker is written once, not per turn')
        }),
      ),
    spawns(2),
  )

  live(
    'approves every tool (--auto-approve) only when the thread approval mode is full-access',
    () =>
      withVibe(
        'vibe',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('needs-a-tool please')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'autoApprove:true')
          }),
        { plugins: [approvalsPlugin({ defaultMode: 'full-access' })] },
      ),
    spawns(1),
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withVibe('vibe-hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe' })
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
    // The fake Vibe child loads Effect's platform layer to write its report, so its spawn costs more than the other CLIs'.
    spawns(1) + 10_000,
  )

  live(
    'a quota refusal fails the run with the report message, which is what the account fallback reads',
    () =>
      withVibe(
        'vibe',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
            assert.strictEqual(started.state, 'failed')
            assert.include((yield* detailOf(started.runId)).reason ?? '', 'You have reached your usage limit.')
          }),
        { account: dirs => [accountIn(`${dirs.home}/exhausted`)], plugins: [refusals()] },
      ),
    spawns(1),
  )
})
