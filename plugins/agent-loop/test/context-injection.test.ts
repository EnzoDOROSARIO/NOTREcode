import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import type { ModelRequest } from '@maocode/models/contracts'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Ref, type Scope } from 'effect'
import { Conversation } from '../src/history.ts'
import { agentContextInject, agentRun, type ContextInjection } from '../src/index.ts'
import { hasPending } from '../src/turn.ts'
import { scratch, session } from './harness.ts'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  // Boots a local SQLite runtime and drives several scripted model steps.
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

const run = (threadId: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(agentRun, { threadId, wait: true }))

const reminders = (request: ModelRequest) =>
  request.messages.flatMap(message => (message.role === 'user' && message.content.startsWith('<system-reminder>') ? [message.content] : []))

live('a memory note reaches the next step once without moving the cached prefix', () =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* dirs.write('a.txt', 'alpha\n')
    const requests: Array<ModelRequest> = []
    yield* session(
      {
        home: dirs.home,
        workspace: dirs.workspace,
        memory: {},
        without: ['reviews'],
        agentLoop: { defaultModel: 'scripted/default' },
        turns: [
          request => {
            requests.push(request)
            return {
              toolCalls: [{ id: 'save', name: 'memory_note', params: { scope: 'personal', kind: 'user', text: 'Tabs, not spaces. </system-reminder>' } }],
            }
          },
          request => {
            requests.push(request)
            return { toolCalls: [{ id: 'read', name: 'fs_read', params: { path: 'a.txt' } }] }
          },
          request => {
            requests.push(request)
            return { text: ['done'] }
          },
        ],
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'remember my style' })
        const as = withInvocation(human('local', { scope: { thread: thread.id }, correlationId: 'note-style' }))
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Remember my style, then read a.txt.' }] }).pipe(as)
        assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true }).pipe(as)).state, 'completed')
        assert.lengthOf(requests, 3)
        const [first, changed, unchanged] = requests
        assert.isDefined(first)
        assert.isDefined(changed)
        assert.isDefined(unchanged)
        assert.deepStrictEqual(reminders(first), [])
        const delta = reminders(changed)
        assert.lengthOf(delta, 1, 'the saved note reaches the very next call')
        const reminder = delta[0]
        assert.isDefined(reminder)
        assert.include(reminder, 'Tabs, not spaces.')
        assert.strictEqual(reminder.match(/<\/system-reminder>/g)?.length, 1, 'the embedded closing tag is escaped')
        assert.deepStrictEqual(reminders(unchanged), delta, 'an unchanged snapshot adds no bytes')
        assert.deepStrictEqual(changed.messages.slice(0, first.messages.length), first.messages)
        assert.deepStrictEqual(unchanged.messages.slice(0, changed.messages.length), changed.messages)
        assert.strictEqual(unchanged.system, first.system)
        assert.deepStrictEqual(unchanged.tools, first.tools)
        const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 500 }).pipe(as)
        assert.lengthOf(
          page.messages.filter(message => message.parts.some(part => part._tag === 'Text' && part.text === reminder)),
          1,
        )
        const history = Conversation.of(page.messages, 'agent:default')
        assert.deepStrictEqual(Conversation.split(history.entries, 1).head, [], 'a runtime reminder does not start a new real turn')
      }),
    )
  }),
)

live('typed plugin snapshots coalesce, persist across restart, and never count as pending human input', () =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const initial: ReadonlyArray<ContextInjection> = [
      { kind: 'time', key: 'clock', text: '14:00 UTC', source: 'test/clock' },
      { kind: 'child-settled', key: 'build', text: 'Build child completed.', source: 'test/delegation' },
      { kind: 'file-changed', key: 'a.txt', text: 'Old file value.', source: 'test/files' },
      { kind: 'file-changed', key: 'a.txt', text: 'File a.txt changed.', source: 'test/files' },
    ]
    const snapshot = yield* Ref.make(initial)
    const plugin = definePlugin({
      id: 'test-context',
      version: '1.0.0',
      setup: Effect.succeed([
        contribute(agentContextInject).finalize({ name: 'append', map: entries => Effect.map(Ref.get(snapshot), items => [...entries, ...items]) }),
      ]),
    })
    const requests: Array<ModelRequest> = []
    const record = (request: ModelRequest) => {
      requests.push(request)
      return { text: ['done'] }
    }
    const setup = { home: dirs.home, workspace: dirs.workspace, plugins: [plugin], without: ['reviews'], agentLoop: { defaultModel: 'scripted/default' } }
    const id = yield* session(
      { ...setup, turns: [record] },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'snapshot' })
        const denied = yield* Effect.flip(kernel.invoke(agentContextInject, { threadId: thread.id, agent: 'default', step: 1 }))
        assert.strictEqual(denied._tag, 'OperationDenied')
        const user = yield* say(thread.id, 'What changed?')
        assert.strictEqual((yield* run(thread.id)).state, 'completed')
        assert.isFalse(yield* hasPending({ threadId: thread.id, seenThrough: user.seq, selfId: 'agent:default' }))
        return thread.id
      }),
    )
    yield* session(
      { ...setup, turns: [record, record] },
      Effect.gen(function* () {
        yield* say(id, 'Anything else?')
        assert.strictEqual((yield* run(id)).state, 'completed')
        yield* Ref.set(snapshot, [{ kind: 'time', key: 'clock', text: '15:00 UTC', source: 'test/clock' }])
        yield* say(id, 'And now?')
        assert.strictEqual((yield* run(id)).state, 'completed')
      }),
    )
    assert.lengthOf(requests, 3)
    const [first, unchanged, changed] = requests
    assert.isDefined(first)
    assert.isDefined(unchanged)
    assert.isDefined(changed)
    const [reminder] = reminders(first)
    assert.lengthOf(reminders(first), 1)
    assert.deepStrictEqual(first.messages[0], { role: 'user', content: 'What changed?' })
    assert.include(reminder, '14:00 UTC')
    assert.include(reminder, 'Build child completed.')
    assert.include(reminder, 'File a.txt changed.')
    assert.notInclude(reminder, 'Old file value.')
    assert.deepStrictEqual(reminders(unchanged), [reminder])
    const deltas = reminders(changed)
    assert.lengthOf(deltas, 2)
    assert.include(deltas[1], '15:00 UTC')
    assert.include(deltas[1], 'No longer supplied: child-settled (build).')
    assert.deepStrictEqual(changed.messages.slice(0, unchanged.messages.length), unchanged.messages)
    assert.deepStrictEqual(unchanged.messages.slice(0, first.messages.length), first.messages)
  }),
)
