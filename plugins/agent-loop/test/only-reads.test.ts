import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsApprove } from '@notrecode/runs'
import { type Message, messagesList, messagesSend, threadsCreate, threadsLink } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
import { agentRun } from '../src/index.ts'
import { fixtureApproval, type RecordedCall, scratch, session } from './harness.ts'

const model = 'scripted/default'
const kernelBoot = 15_000

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

const hold = (threadId: string, value: boolean) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(configSet, { key: 'approvals.onlyReads', value, scope: 'thread', thread: threadId }))

const resultsOf = (messages: ReadonlyArray<Message>) =>
  new Map(
    messages.flatMap(message =>
      message.parts.flatMap(part =>
        part._tag === 'ToolResult' ? [[part.callId, { output: JSON.stringify(part.output), isError: part.isError }] as const] : [],
      ),
    ),
  )

const resultsIn = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => resultsOf(page.messages)))

describe('a thread that only reads', () => {
  it.live(
    'in full access: every change is refused before it runs, a command cannot write, and reading works',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('a.txt', 'alpha\n')
        const changes = [
          { id: 'write', name: 'fs_write', params: { path: 'new.txt', content: 'x' } },
          { id: 'edit', name: 'fs_edit', params: { path: 'a.txt', edits: [{ old: 'alpha', new: 'beta' }] } },
        ]
        const shell = { id: 'shell', name: 'shell_run', params: { command: 'echo beta > a.txt' } }
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            approvals: { defaultMode: 'full-access' },
            agentLoop: { defaultModel: model },
            turns: [{ toolCalls: [{ id: 'read', name: 'fs_read', params: { path: 'a.txt' } }, ...changes, shell] }, { text: ['done'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'side' })
            yield* say(thread.id, 'try everything')
            yield* hold(thread.id, true)
            assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
            const results = yield* resultsIn(thread.id)
            assert.isFalse(results.get('read')?.isError)
            for (const change of changes) {
              assert.isTrue(results.get(change.id)?.isError, `${change.name} is refused`)
              assert.include(results.get(change.id)?.output ?? '', 'this thread only reads')
            }
            // A command runs in the sandbox where the machine has one, and is refused where it has none: neither succeeds.
            assert.isDefined(results.get('shell'))
            assert.notInclude(results.get('shell')?.output ?? '', '"exitCode":0')
            assert.strictEqual(yield* dirs.read('a.txt'), 'alpha\n')
            assert.isFalse(yield* dirs.exists('new.txt'))
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    kernelBoot,
  )

  it.live(
    'an agent that asks before every change is refused at once: nobody is asked to approve what cannot run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            agentLoop: { defaultModel: model, agents: [{ id: 'default', approvalMode: 'ask' }] },
            turns: [{ toolCalls: [{ id: 'write', name: 'fs_write', params: { path: 'new.txt', content: 'x' } }] }, { text: ['done'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'side' })
            yield* say(thread.id, 'write it')
            yield* hold(thread.id, true)
            assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
            assert.include((yield* resultsIn(thread.id)).get('write')?.output ?? '', 'this thread only reads')
            assert.isFalse(yield* dirs.exists('new.txt'))
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    kernelBoot,
  )

  it.live(
    'a subagent already in its turn is refused its next change once the thread above it only reads',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<RecordedCall>>([])
        const record = (id: string) => ({ toolCalls: [{ id, name: 'fixture_record', params: { note: id, count: 1 } }] })
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            plugins: [fixtureApproval(calls)],
            agentLoop: { defaultModel: model, agents: [{ id: 'default', model, tools: ['fixture.record'], approvalMode: 'inherit' }] },
            turns: [record('before'), record('after'), { text: ['done'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const lead = yield* kernel.invoke(threadsCreate, { title: 'lead' })
            const sub = yield* kernel.invoke(threadsCreate, { title: 'sub' })
            const below = yield* kernel.invoke(threadsCreate, { title: 'below' })
            yield* kernel.invoke(threadsLink, { threadId: sub.id, parentId: lead.id, kind: 'delegation' })
            yield* kernel.invoke(threadsLink, { threadId: below.id, parentId: sub.id, kind: 'delegation' })
            yield* say(below.id, 'write twice')
            // The turn is under way, parked on its first change, when the person switches the thread at the top.
            const parked = yield* kernel.invoke(agentRun, { threadId: below.id, wait: true })
            assert.strictEqual(parked.state, 'waitingApproval')
            yield* hold(lead.id, true)
            yield* kernel.invoke(runsApprove, { runId: parked.runId, remember: 'thread' })
            const results = yield* resultsIn(below.id)
            for (const id of ['before', 'after']) {
              assert.include(results.get(id)?.output ?? '', 'this thread only reads')
              assert.include(results.get(id)?.output ?? '', lead.id)
            }
            assert.lengthOf(yield* Ref.get(calls), 0)
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    kernelBoot,
  )

  it.live(
    'it wins over an approval given for the whole thread, and over one given after the switch',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<RecordedCall>>([])
        const record = (id: string) => ({ toolCalls: [{ id, name: 'fixture_record', params: { note: id, count: 1 } }] })
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            plugins: [fixtureApproval(calls)],
            agentLoop: { defaultModel: model, agents: [{ id: 'default', model, tools: ['fixture.record'], approvalMode: 'inherit' }] },
            turns: [record('late'), { text: ['one'] }, record('first'), { text: ['two'] }, record('remembered'), { text: ['three'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'side' })
            // Parked, switched to reading, then approved by a person who had the old question open.
            yield* say(thread.id, 'one')
            const parked = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            assert.strictEqual(parked.state, 'waitingApproval')
            yield* hold(thread.id, true)
            yield* kernel.invoke(runsApprove, { runId: parked.runId })
            assert.include((yield* resultsIn(thread.id)).get('late')?.output ?? '', 'this thread only reads')
            assert.lengthOf(yield* Ref.get(calls), 0)
            // Allowed for the whole thread while it may write …
            yield* hold(thread.id, false)
            yield* say(thread.id, 'two')
            const asked = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            yield* kernel.invoke(runsApprove, { runId: asked.runId, remember: 'thread' })
            assert.lengthOf(yield* Ref.get(calls), 1)
            // … and refused once it only reads.
            yield* hold(thread.id, true)
            yield* say(thread.id, 'three')
            assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
            assert.include((yield* resultsIn(thread.id)).get('remembered')?.output ?? '', 'this thread only reads')
            assert.lengthOf(yield* Ref.get(calls), 1)
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    kernelBoot,
  )
})
