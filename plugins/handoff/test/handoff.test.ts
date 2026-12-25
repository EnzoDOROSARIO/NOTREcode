import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsArchive, threadsDiff, threadsList, threadsTree } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import type { ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { handoffBrief, handoffList, threadsHandoff } from '../src/index.ts'
import { handoffExposures } from '../src/exposures.ts'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { agentOfRequest, fullAccess, lastUserText, messagesOf, scratch, session, settled, textsOf, threadWith } from './harness.ts'

/** Real SQLite boots and up to three scripted turns; the 2 s default is too tight for a cold runtime boot. */
const timeout = 8_000

const TurnInput = Schema.Struct({ agent: Schema.String, model: Schema.String })

/** Every scripted call, by agent: the native agents answer with their name, the summarizer with a fixed summary. */
const recorder = () => {
  const requests: Array<ModelRequest> = []
  const script = (request: ModelRequest) => {
    requests.push(request)
    const agent = agentOfRequest(request)
    return { text: [agent === 'summarizer' ? 'Goal: fix login. State: cookie path found.' : `${agent} answers`] }
  }
  return { requests, script }
}

describe('threads.handoff', () => {
  it('prints the thread ids handoff list points at in full, so the next thread command takes them', () => {
    const isTool = (entry: (typeof handoffExposures)[number]): entry is ToolExposure => entry._tag === 'Tool'
    const listed = handoffExposures.filter(isTool).find(entry => entry.operation === handoffList.id)
    assert.isDefined(listed?.render, 'handoff.list renders its own answer')
    const output = {
      owner: null,
      handoffs: [
        {
          id: 'handoff-1',
          mode: 'summarize' as const,
          sourceThreadId: 'thread-source-1111',
          threadId: 'thread-target-2222',
          from: { agent: 'default', model: null },
          to: { agent: 'default', model: null },
          throughSeq: 3,
          by: 'alice',
          at: 1_700_000_000_000,
        },
      ],
    }
    const rendered = renderOutput({ spec: listed?.render ?? assert.fail('no render'), output })
    const text = rendered?.lines.map(line => line.text).join('\n') ?? ''
    assert.include(text, 'thread-source-1111', 'a truncated source id cannot be typed into threads.show')
    assert.include(text, 'thread-target-2222', 'a truncated target id cannot be typed into threads.show')
  })
  it.live(
    'an agent hands off its own thread; another thread is refused and no thread is left behind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // Under the other modes a command-line agent's call already waits for a person before this rule is reached.
        yield* fullAccess(dirs.home)
        yield* session(
          { home: dirs.home, script: recorder().script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const own = yield* threadWith(kernel, 'The agent works here.')
            const other = yield* threadWith(kernel, 'Somebody else works here.')
            const byAgent = (threadId: string) =>
              kernel
                .invoke(threadsHandoff, { threadId, to: { agent: 'reviewer' }, mode: 'summarize', run: false })
                .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: own.id }, correlationId: 'handoff-by-agent' }))
            assert.notStrictEqual((yield* byAgent(own.id)).handoff.threadId, own.id)
            for (const participant of [{ id: 'agent:default', kind: 'agent' } as const, { id: 'mcp:claude-code', kind: 'mcp' } as const]) {
              const inPlace = (threadId: string) =>
                kernel
                  .invoke(threadsHandoff, { threadId, to: { agent: 'reviewer' }, mode: 'continue', run: false })
                  .pipe(withInvocation({ participant, scope: { thread: own.id }, correlationId: 'handoff-in-place' }))
              const held = (yield* messagesOf(kernel, other.id)).length
              const taken = yield* Effect.flip(inPlace(other.id))
              assert.strictEqual(taken._tag, 'HandoffRefused', `${participant.kind}: another thread is not its to hand over`)
              assert.include('hint' in taken ? taken.hint : '', 'send that thread a message')
              assert.strictEqual((yield* messagesOf(kernel, other.id)).length, held, 'nothing is posted there')
              assert.isNull((yield* kernel.invoke(handoffList, { threadId: other.id })).owner)
              assert.strictEqual((yield* inPlace(own.id)).handoff.threadId, own.id)
            }
            const before = (yield* kernel.invoke(threadsList, {})).threads.length
            const refused = yield* Effect.flip(byAgent(other.id))
            assert.strictEqual(refused._tag, 'HandoffFailure')
            assert.include('hint' in refused ? refused.hint : '', 'ask a person')
            assert.strictEqual((yield* kernel.invoke(threadsList, {})).threads.length, before)
          }),
        )
      }),
    timeout,
  )

  it.live(
    'summarize: a new linked thread starts with the brief, the target agent answers it, the source is untouched',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = recorder()
        yield* session(
          { home: dirs.home, script: calls.script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const source = yield* threadWith(kernel, 'The login form rejects valid passwords; find out why.')
            yield* kernel.invoke(agentRun, { threadId: source.id, wait: true })
            const before = yield* messagesOf(kernel, source.id)

            const result = yield* kernel.invoke(threadsHandoff, { threadId: source.id, to: { agent: 'reviewer' }, mode: 'summarize', note: 'Review the fix.' })
            assert.notStrictEqual(result.handoff.threadId, source.id)
            assert.deepStrictEqual(result.handoff.from, { agent: 'default', model: null }, 'the last agent author is the previous owner')
            assert.deepStrictEqual(result.handoff.to, { agent: 'reviewer', model: null })
            assert.strictEqual(result.handoff.throughSeq, 2)
            assert.strictEqual(result.messageSeq, 1, 'the brief is the first message')
            assert.isTrue(result.started)
            const runId = result.runId ?? ''
            yield* settled(kernel, runId)

            const target = yield* messagesOf(kernel, result.handoff.threadId)
            const [brief, answer] = textsOf(target)
            assert.include(brief, '# Handoff: Fix the login bug')
            assert.include(brief, 'The login form rejects valid passwords; find out why.')
            assert.include(brief, '[seq 2] agent:default: default answers')
            assert.include(brief, 'Review the fix.')
            assert.strictEqual(answer, 'reviewer answers')
            const reviewerCall = calls.requests.find(request => agentOfRequest(request) === 'reviewer')
            assert.include(lastUserText(reviewerCall ?? { model: '', messages: [] }), '# Handoff: Fix the login bug', 'the brief is the reviewer’s prompt')
            assert.isFalse(
              calls.requests.some(request => agentOfRequest(request) === 'summarizer'),
              'no model summary by default',
            )

            const tree = yield* kernel.invoke(threadsTree, { threadId: result.handoff.threadId })
            assert.deepStrictEqual(
              tree.nodes.map(node => [node.thread.id, node.parent?.kind ?? null, node.parent?.seq ?? null]),
              [
                [source.id, null, null],
                [result.handoff.threadId, 'handoff', 2],
              ],
            )
            assert.strictEqual((yield* kernel.invoke(threadsDiff, { threadId: result.handoff.threadId })).relation, 'ancestor')
            assert.deepStrictEqual(yield* messagesOf(kernel, source.id), before, 'the source thread is not written')

            const listed = yield* kernel.invoke(handoffList, { threadId: result.handoff.threadId })
            assert.deepStrictEqual(listed.owner, { agent: 'reviewer', model: null })
            assert.deepStrictEqual(
              listed.handoffs.map(handoff => handoff.id),
              [result.handoff.id],
            )
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'continue: the same thread goes to the new agent and model, later agent.run calls without an agent follow it, and handing back reverses it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = recorder()
        yield* session(
          { home: dirs.home, script: calls.script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'Rename the config key.')
            yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })

            const switched = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { agent: 'reviewer', model: 'scripted/other' },
              mode: 'continue',
              run: false,
            })
            assert.strictEqual(switched.handoff.threadId, thread.id)
            assert.isNull(switched.runId)
            // A turn that names no agent goes to the owner, with its model. Awaited here rather than started by the
            // handoff, so the next agent.run cannot join a turn whose journal ended but whose fiber has not exited yet.
            const owned = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            assert.isTrue(owned.started)
            assert.deepStrictEqual(Schema.decodeUnknownSync(TurnInput)((yield* kernel.invoke(runsGet, { runId: owned.runId })).input), {
              agent: 'reviewer',
              model: 'scripted/other',
            })
            const texts = textsOf(yield* messagesOf(kernel, thread.id))
            assert.include(texts[2] ?? '', 'Handoff: reviewer (scripted/other) continues this thread')
            assert.strictEqual(texts[3], 'reviewer answers')
            const reviewerCall = calls.requests.findLast(request => agentOfRequest(request) === 'reviewer')
            assert.strictEqual(reviewerCall?.model, 'scripted/other')
            assert.isTrue(
              reviewerCall?.messages.some(message => message.role === 'user' && message.content.includes('Rename the config key.')),
              'the history reaches the new agent',
            )
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Also update the docs.' }] })

            const followUp = yield* kernel.invoke(threadsHandoff, { threadId: thread.id, to: { agent: 'default' }, mode: 'continue', run: false })
            assert.isNull(followUp.runId)
            assert.deepStrictEqual(followUp.handoff.from, { agent: 'reviewer', model: 'scripted/other' })
            const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
            assert.strictEqual(Schema.decodeUnknownSync(TurnInput)(detail.input).agent, 'default', 'handing back reverses the switch')
            assert.deepStrictEqual((yield* kernel.invoke(handoffList, { threadId: thread.id })).owner, { agent: 'default', model: null })
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'continue: the model the thread is set to moves with it; one the new agent can run stays as the person picked it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script: recorder().script, external: { fakeCli: dirs.fakeCli, workspace: dirs.workspace } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const codex = { model: 'codex/gpt-5.5', account: 'codex-1', effort: null }
            /** The route a thread set to `route` keeps once it went to `to`. */
            const after = (route: Schema.Json, to: typeof threadsHandoff.input.Type.to) =>
              Effect.gen(function* () {
                const thread = yield* threadWith(kernel, 'Rename the config key.')
                yield* kernel.invokeEncoded('config.set', { key: 'agent-loop.modelRoute', value: route, scope: 'thread', thread: thread.id })
                yield* kernel.invoke(threadsHandoff, { threadId: thread.id, to, mode: 'continue', run: false })
                const kept = yield* kernel.invoke(configResolve, { key: 'agent-loop.modelRoute', threadId: thread.id })

                return kept.source === 'thread' ? kept.value : null
              })
            const opus = { model: 'claude-code/opus', account: null, effort: null }
            assert.deepStrictEqual(yield* after(codex, { agent: 'claude-code', model: 'opus' }), opus, 'a bare name gets its runtime')
            assert.deepStrictEqual(yield* after(codex, { agent: 'claude-code', model: 'claude-code/opus' }), opus)
            assert.isNull(yield* after(codex, { agent: 'claude-code' }), 'Claude Code cannot run it, so its own default counts')
            assert.isNull(yield* after(codex, { agent: 'reviewer' }), 'a native agent cannot run it either')
            const picked = { ...opus, account: 'work', pickedBy: 'person' }
            assert.deepStrictEqual(yield* after(picked, { agent: 'claude-code' }), picked)
            assert.deepStrictEqual(yield* after(picked, { agent: 'claude-code', model: 'opus' }), picked)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'a summarize handoff to an agent with no model, from a thread nothing picked a model for, fails with the way to pick one',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script: () => ({ text: ['never asked'] }), unrouted: true },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'Speed up the build.')
            const refused = yield* Effect.flip(kernel.invoke(threadsHandoff, { threadId: thread.id, to: { agent: 'default' }, mode: 'summarize' }))
            assert.strictEqual(refused._tag, 'HandoffFailure')
            assert.match(refused.message, /^agent\.run failed: TurnRouteMissing/u)
            assert.include(refused.hint, 'model picker')
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'modelSummary adds a model-written section; refusals name the way out',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = recorder()
        yield* session(
          { home: dirs.home, script: calls.script },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'Speed up the build.')
            const summarized = yield* kernel.invoke(threadsHandoff, {
              threadId: thread.id,
              to: { agent: 'reviewer', model: 'scripted/default' },
              mode: 'summarize',
              modelSummary: true,
              run: false,
            })
            const [brief] = textsOf(yield* messagesOf(kernel, summarized.handoff.threadId))
            assert.include(brief, '## Model summary\n\nGoal: fix login. State: cookie path found.')
            assert.strictEqual(calls.requests.filter(request => agentOfRequest(request) === 'summarizer').length, 1)

            const noModel = yield* Effect.flip(
              kernel.invoke(threadsHandoff, { threadId: thread.id, to: { agent: 'reviewer' }, mode: 'summarize', modelSummary: true }),
            )
            assert.strictEqual(noModel._tag, 'HandoffRefused')
            const unknown = yield* Effect.flip(kernel.invoke(threadsHandoff, { threadId: thread.id, to: { agent: 'nobody' }, mode: 'continue' }))
            assert.strictEqual(unknown._tag, 'HandoffRefused')
            assert.include(unknown.hint, 'agents.list')
            const empty = yield* Effect.flip(kernel.invokeEncoded('threads.handoff', { threadId: thread.id, to: {}, mode: 'continue' }))
            assert.strictEqual(empty._tag, 'InvalidInput')
            yield* kernel.invoke(threadsArchive, { thread: thread.id })
            const archived = yield* Effect.flip(kernel.invoke(threadsHandoff, { threadId: thread.id, to: { agent: 'reviewer' }, mode: 'continue' }))
            assert.strictEqual(archived._tag, 'HandoffRefused')
            assert.include(archived.hint, 'summarize')

            const preview = yield* kernel.invoke(handoffBrief, { threadId: thread.id, maxBriefBytes: 1_024 })
            assert.include(preview.brief, 'Speed up the build.')
            assert.isAtMost(preview.bytes, 1_024)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )

  it.live(
    'handoffs made in the same millisecond: the last one made owns the thread and is listed first',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { home: dirs.home, script: () => ({ text: ['never asked'] }) },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith(kernel, 'Rename the config key.')
            // A clock that stands still for the handoffs only; the runtime around them keeps the real one.
            const made = yield* Effect.forEach(['reviewer', 'default', 'reviewer', 'default', 'reviewer', 'default'], agent =>
              kernel.invoke(threadsHandoff, { threadId: thread.id, to: { agent }, mode: 'continue', run: false }),
            ).pipe(Effect.provide(TestClock.layer()))
            assert.lengthOf(new Set(made.map(each => each.handoff.at)), 1, 'one millisecond for all')

            const listed = yield* kernel.invoke(handoffList, { threadId: thread.id })
            assert.deepStrictEqual(
              listed.handoffs.map(handoff => handoff.id),
              made.map(each => each.handoff.id).toReversed(),
            )
            assert.deepStrictEqual(listed.owner, { agent: 'default', model: null })
            assert.deepStrictEqual(
              made.map(each => each.handoff.from?.agent ?? null).slice(1),
              ['reviewer', 'default', 'reviewer', 'default', 'reviewer'],
              'each handoff names the owner before it',
            )
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    timeout,
  )
})
