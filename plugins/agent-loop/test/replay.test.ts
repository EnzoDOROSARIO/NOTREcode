import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { ScriptedStep, ScriptedTurn } from '@notrecode/models'
import { runsDiffRecords, runsFork, runsPrune, runsRecord, runsReplay } from '@notrecode/runs'
import { messagesList, messagesSend, threadsCreate, threadsTree } from '@notrecode/threads/contracts'
import { Effect, Exit, Ref, Schema, type Scope } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/**
 * `fixture.echo`, counted. `variant: 'v2'` changes the tool's description (what the model is offered) and adds a
 * second operation under the same plugin version, so only the plugin's kernel hash tells the two loads apart.
 */
const echoPlugin = (options: { readonly calls: Ref.Ref<number>; readonly variant: 'v1' | 'v2' }) => {
  const echo = defineOperation({
    id: 'fixture.echo',
    kind: 'query',
    description: options.variant === 'v1' ? 'Echoes the text back.' : 'Echoes the text back, upper-cased.',
    input: Schema.Struct({ text: Schema.String }),
    output: Schema.Struct({ echoed: Schema.String }),
  })
  const ping = defineOperation({ id: 'fixture.ping', kind: 'query', description: 'Pong.', input: Schema.Struct({}), output: Schema.Struct({}) })
  return definePlugin({
    id: 'fixture-echo',
    version: '1.0.0',
    operations: options.variant === 'v1' ? [echo] : [echo, ping],
    setup: Effect.succeed([
      contribute(echo).impl({
        name: 'echo',
        run: input =>
          Effect.as(
            Ref.update(options.calls, count => count + 1),
            { echoed: input.text },
          ),
      }),
      ...(options.variant === 'v1' ? [] : [contribute(ping).impl({ name: 'pong', run: () => Effect.succeed({}) })]),
    ]),
  })
}

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread.id
  })

const transcript = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page =>
      page.messages.map(message => `${message.seq}:${JSON.stringify(message.parts)}`),
    ),
  )

describe('agent turn replay and run records', () => {
  // Three process lifetimes on one home, each booting the full runtime: 4 s alone, past 10 s on a loaded machine.
  live(
    'replays a scripted turn with zero model and tool calls; a changed tool definition and plugin hash are reported',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const modelCalls = yield* Ref.make(0)
        const toolCalls = yield* Ref.make(0)
        const counted =
          (answer: ScriptedTurn): ScriptedStep =>
          () => {
            Effect.runSync(Ref.update(modelCalls, count => count + 1))
            return answer
          }
        const turns = [counted({ text: ['Echoing.'], toolCalls: [{ name: 'fixture_echo', params: { text: 'hi' } }] }), counted({ text: ['Echoed hi.'] })]
        const base = { home: dirs.home, workspace: dirs.workspace, agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.echo'] }] } }

        const first = yield* session(
          { ...base, turns, plugins: [echoPlugin({ calls: toolCalls, variant: 'v1' })] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('echo hi')
            const run = yield* kernel.invoke(agentRun, { threadId, wait: true })

            assert.strictEqual(run.state, 'completed')
            return { runId: run.runId, threadId, messages: yield* transcript(threadId), record: yield* kernel.invoke(runsRecord, { runId: run.runId }) }
          }),
        )
        assert.strictEqual(yield* Ref.get(modelCalls), 2)
        assert.strictEqual(yield* Ref.get(toolCalls), 1)
        assert.deepStrictEqual(
          first.record.entries.map(entry => entry.name),
          ['step:1:routes', 'step:1:model', 'step:2:routes', 'step:2:model'],
        )
        const modelEntry = first.record.entries.find(entry => entry.name === 'step:1:model')
        assert.include(JSON.stringify(modelEntry?.data), `"model":"${model}"`)
        assert.isTrue(first.record.plugins.some(plugin => plugin.id === 'fixture-echo'))

        const replayed = yield* session(
          { ...base, turns, plugins: [echoPlugin({ calls: toolCalls, variant: 'v1' })] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = yield* kernel.invoke(runsReplay, { runId: first.runId })

            return { report, messages: yield* transcript(first.threadId) }
          }),
        )
        assert.strictEqual(replayed.report.outcome, 'identical', replayed.report.message)
        assert.isNull(replayed.report.planDrift)
        assert.includeMembers([...replayed.report.replayed], ['step:1:model', 'step:1:tool:0:fixture.echo', 'step:1:results', 'step:2:model'])
        assert.strictEqual(yield* Ref.get(modelCalls), 2, 'the replay called no model')
        assert.strictEqual(yield* Ref.get(toolCalls), 1, 'the replay called no tool')
        assert.deepStrictEqual(replayed.messages, first.messages, 'the thread holds the same messages: the replay posted nothing')

        const changed = yield* session(
          { ...base, turns, plugins: [echoPlugin({ calls: toolCalls, variant: 'v2' })] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = yield* kernel.invoke(runsReplay, { runId: first.runId })
            const threadId = yield* startThread('echo hi')
            const second = yield* kernel.invoke(agentRun, { threadId, wait: true })

            return { report, diff: yield* kernel.invoke(runsDiffRecords, { a: first.runId, b: second.runId }) }
          }),
        )
        assert.strictEqual(changed.report.outcome, 'diverged')
        assert.deepInclude(changed.report.divergence, { kind: 'inputs', activity: 'step:1:model' })
        const tool = changed.report.divergence?.fields.find(field => field.path === 'step:1:model.tools.byName.fixture_echo')
        assert.include(tool?.explanation ?? '', "tool fixture_echo's definition changed", changed.report.message)
        assert.include(changed.report.message, "tool fixture_echo's definition changed")
        assert.isTrue(
          changed.report.planDrift?.changed.some(change => change.startsWith('plugin fixture-echo@1.0.0 changed what it defines: hash')),
          JSON.stringify(changed.report.planDrift),
        )
        const plugin = changed.diff.differences.find(entry => entry.path === 'plugins.fixture-echo')
        assert.include(plugin?.explanation ?? '', 'plugin fixture-echo@1.0.0 changed what it defines: hash')
        assert.isTrue(changed.diff.differences.some(entry => entry.path === 'step:1:model.tools.byName.fixture_echo'))
      }),
    20_000,
  )

  // Two runtime lifetimes plus a live branch turn: 3 s alone, past 10 s on a loaded machine.
  live(
    'a fork keeps the first step, reruns the tool and calls the model live in a forked thread; the original thread is untouched; pruning releases the prompt text',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const modelCalls = yield* Ref.make(0)
        const toolCalls = yield* Ref.make(0)
        const counted =
          (answer: ScriptedTurn): ScriptedStep =>
          () => {
            Effect.runSync(Ref.update(modelCalls, count => count + 1))
            return answer
          }
        const base = { home: dirs.home, workspace: dirs.workspace, agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.echo'] }] } }
        const first = yield* session(
          {
            ...base,
            turns: [counted({ text: ['Echoing.'], toolCalls: [{ name: 'fixture_echo', params: { text: 'hi' } }] }), counted({ text: ['Echoed hi.'] })],
            plugins: [echoPlugin({ calls: toolCalls, variant: 'v1' })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('echo hi')
            const run = yield* kernel.invoke(agentRun, { threadId, wait: true })

            return { runId: run.runId, threadId, messages: yield* transcript(threadId), record: yield* kernel.invoke(runsRecord, { runId: run.runId }) }
          }),
        )
        const promptStep = first.record.entries.find(entry => entry.name === 'step:1:model')
        const ref = /artifact:(sha256:[0-9a-f]{64})/.exec(JSON.stringify(promptStep?.data))?.[1] ?? ''
        assert.notStrictEqual(ref, '', 'the step recorded its prompt text as an artifact')

        yield* session(
          { ...base, turns: [counted({ text: ['Forked answer.'] })], plugins: [echoPlugin({ calls: toolCalls, variant: 'v1' })] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const forked = yield* kernel.invoke(runsFork, { runId: first.runId, through: 1 })
            assert.strictEqual(forked.run.state, 'completed', forked.run.reason ?? '')
            const branch = forked.threadId ?? ''
            assert.notStrictEqual(branch, first.threadId)
            assert.deepStrictEqual(yield* transcript(first.threadId), first.messages, 'the original thread is untouched')
            const messages = yield* transcript(branch)
            assert.deepStrictEqual(messages.slice(0, 2), first.messages.slice(0, 2), 'the branch starts with what the kept step saw and wrote')
            assert.include(messages.at(-1) ?? '', 'Forked answer.')
            assert.strictEqual(yield* Ref.get(modelCalls), 3, 'one live model call in the branch, none for the kept step')
            assert.strictEqual(yield* Ref.get(toolCalls), 2, 'the tool call after the kept step ran live again')
            const tree = JSON.stringify(yield* kernel.invoke(threadsTree, { threadId: first.threadId }))
            assert.include(tree, branch, 'the branch is linked in the thread tree')

            // A fork that keeps every step calls no model, so only the hold it inherits keeps the prompt text.
            const journaled = (yield* kernel.invoke(runsReplay, { runId: first.runId })).journaled
            const copy = yield* kernel.invoke(runsFork, { runId: first.runId, through: journaled })
            assert.strictEqual(yield* Ref.get(modelCalls), 3, 'a full copy runs no model call')
            const artifact = (id: string) => Effect.exit(kernel.invokeEncoded('artifacts.get', { id }))
            yield* kernel.invoke(runsPrune, { runIds: [first.runId, forked.run.runId], confirm: true })
            assert.isTrue(Exit.isSuccess(yield* artifact(ref)), 'the full copy still holds the prompt text')
            yield* kernel.invoke(runsPrune, { runIds: [copy.run.runId], confirm: true })
            assert.isTrue(Exit.isFailure(yield* artifact(ref)), 'no run holds it any more: deleted with the last one')
          }),
        )
      }),
    20_000,
  )
})
