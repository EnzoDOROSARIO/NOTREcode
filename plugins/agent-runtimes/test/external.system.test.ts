import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentInterrupt, agentRun, agentsGet, agentSteer, agentsList } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { inboxList } from '@maocode/inbox/contracts'
import { usageReport } from '@maocode/observability'
import { runsGet, runsWatch } from '@maocode/runs'
import { messagesList, messagesSend, messagesWatch, threadsCreate, type Message, type MessagePart } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, type Scope, Stream } from 'effect'
import { sessionMarkerKind } from '../src/index.ts'
import { agentOscKind } from '../src/notification.ts'
import { scratch, session, type RuntimeMode } from './harness.ts'

/**
 * These spawn the fake CLI (Node) once or twice per test, in the thread workspace: the claims are about process
 * spawning, the CLI JSON stream, durable runs and interrupt. Sized for a shared worker under load, which boots a kernel
 * and a SQLite database before the CLI answers, not for the turn itself.
 */
const spawns = (count: number) => 15_000 + count * 5_000

/** Every test needs the real platform for temp directories and SQLite, plus the fake CLI processes. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const threadWith = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'external task' })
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

interface Scratch {
  readonly home: string
  readonly workspace: string
  readonly fakeCli: string
}

const withSession = (mode: RuntimeMode, use: (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* session({ ...dirs, mode }, use(dirs))
  })

describe.concurrent('external agent runtimes', () => {
  live(
    'agent.steer on an external run: next-step starts the follow-up turn on the same CLI session, now is refused with a way out',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first task')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          const refused = yield* Effect.flip(kernel.invoke(agentSteer, { runId: first.runId, text: 'right now', mode: 'now' }))
          assert.strictEqual(refused._tag, 'SteerUnsupported')
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          assert.notStrictEqual(steer.runId, first.runId)
          const followUp = yield* kernel.stream(runsWatch, { runId: steer.runId }).pipe(
            Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
            Stream.runHead,
          )
          assert.isTrue(followUp._tag === 'Some')
          const text = textOf(yield* messagesOf(threadId))
          assert.include(text, 'prompt:and a follow-up resume:sess-1', 'the steering message is the next turn, resuming the CLI session')
        }),
      ),
    spawns(2),
  )

  live(
    'a terminal notification escape the CLI prints becomes one neutral inbox row for the user, sourced to the agent and thread',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('notify-me when done')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.strictEqual(started.state, 'completed', 'the escape does not break the JSON stream')
          const inbox = yield* kernel.invoke(inboxList, { thread: threadId })
          const row = inbox.items.find(item => item.notification?.kind === agentOscKind.id)
          assert.deepInclude(row, { title: 'Claude Code', body: 'waiting for you', thread: threadId })
          assert.deepStrictEqual(row?.notification?.subject, { kind: 'agent', id: 'claude-code', thread: threadId })
          assert.notInclude(textOf(yield* messagesOf(threadId)), '\u001b')
        }),
      ),
    spawns(1),
  )

  live(
    'runs claude-code in the thread workspace: posts text and tool messages, records usage, stores the session',
    () =>
      withSession('claude', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const threadId = yield* threadWith('read the readme')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.isTrue(started.started)
          assert.strictEqual(started.state, 'completed')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: started.runId })).kind, 'agent.external.claude-code')

          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, 'prompt:read the readme resume:none')
          assert.include(text, 'done')
          // The prompt says its own cwd: the CLI ran in the thread's workspace root, not the harness's.
          const workspace = yield* fs.realPath(dirs.workspace)
          assert.include(text, `cwd:${workspace}`)
          // PWD names that same directory: a CLI reading it (opencode does) must not start in the terminal's directory.
          assert.include(text, `pwd:${dirs.workspace}`)
          assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'toolu-1', tool: 'Read', input: { path: 'README.md' } })
          assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
            _tag: 'ToolResult',
            callId: 'toolu-1',
            output: { text: 'file body' },
            isError: false,
          })
          assert.deepStrictEqual(sessionMarkers(messages), ['sess-1'])

          const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
          const group = usage.groups.find(entry => entry.key === threadId)
          assert.deepInclude(group, { calls: 1, inputTokens: 140, cachedTokens: 20, outputTokens: 30, costMicros: 12_000, estimatedCalls: 0 })

          const agents = yield* kernel.invoke(agentsList, {})
          assert.include(
            agents.map(agent => agent.id),
            'claude-code',
          )
          assert.strictEqual((yield* kernel.invoke(agentsGet, { id: 'claude-code' })).model, null)

          // Nothing new waits: the contract tells the caller to post a message instead of spawning a second CLI.
          const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true }))
          assert.strictEqual(empty._tag, 'NothingToRun')
        }),
      ),
    spawns(1),
  )

  live(
    'resumes the CLI session on the next turn and sends only the new messages',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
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
    'runs codex: shell tool calls and results are informational messages, usage is recorded',
    () =>
      withSession('codex', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('list the files')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
          assert.strictEqual(started.state, 'completed')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: started.runId })).kind, 'agent.external.codex')
          assert.include(
            (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
            'codex',
          )
          const messages = yield* messagesOf(threadId)
          assert.include(textOf(messages), 'prompt:list the files resume:none')
          assert.deepInclude(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'item-1', tool: 'shell', input: { command: 'ls' } })
          assert.deepInclude(findPart(messages, 'ToolResult'), { _tag: 'ToolResult', callId: 'item-1', isError: false })
          assert.deepStrictEqual(sessionMarkers(messages), ['thr-1'])
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
          assert.deepInclude(
            usage.groups.find(entry => entry.key === 'codex'),
            { calls: 1, inputTokens: 100, cachedTokens: 10, outputTokens: 25 },
          )
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'again' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
          assert.include(textOf(yield* messagesOf(threadId)), 'prompt:again resume:thr-1')
        }),
      ),
    spawns(2),
  )

  live(
    'resume: false always starts a fresh CLI session',
    () =>
      withSession('claude-fresh', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          const text = textOf(yield* messagesOf(threadId))
          assert.include(text, 'prompt:first resume:none')
          assert.include(text, 'prompt:second resume:none', 'a fresh session is not resumed from the thread marker')
        }),
      ),
    spawns(2),
  )

  live(
    'claude-code and codex load side by side: each turn runs on its own kind, and interrupt reaches the runtime that owns the run',
    () =>
      withSession('hang-with-codex', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const codexThread = yield* threadWith('list the files')
          const codex = yield* kernel.invoke(agentRun, { threadId: codexThread, agent: 'codex', wait: true })
          assert.strictEqual(codex.state, 'completed')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: codex.runId })).kind, 'agent.external.codex')

          const claudeThread = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId: claudeThread, agent: 'claude-code' })
          const working = yield* kernel.stream(messagesWatch, { thread: claudeThread }).pipe(
            Stream.filter(event => event._tag === 'Delta' && event.message.parts.some(part => part._tag === 'Text' && part.text.includes('working'))),
            Stream.runHead,
          )
          assert.isTrue(working._tag === 'Some')
          yield* kernel.invoke(agentInterrupt, { runId: started.runId })
          const cancelled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'cancelled'),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(cancelled._tag === 'Some', 'the claude-code CLI was killed although codex also wraps agent.interrupt')
        }),
      ),
    spawns(2) + 5_000,
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withSession('hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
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
})
