import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { contribute, definePlugin, type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { runsPlugin } from '@maocode/runs'
import { threadsPlugin } from '@maocode/threads'
import { messagesSend } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, Schema, type Scope } from 'effect'
import { inboxPlugin } from '@maocode/inbox'
import { inboxList } from '@maocode/inbox/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { threadsCreate } from '@maocode/threads/contracts'
import { questionOperations, questionsAnswer, questionsAsk, questionsGet, questionsList, type QuestionsOptions } from '../src/question-contracts.ts'
import { questionContributions } from '../src/questions.ts'

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }
const claude: Invocation = { participant: { id: 'claude', kind: 'agent' }, scope: {}, correlationId: 'corr-claude' }

/** A fresh SQLite file per test. */
const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'questions.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Pick a database' }).pipe(withInvocation(alice))

/** The agent loop's question contributions alone, so the test needs no model or agent. */
const questionsUnderTest = (options: QuestionsOptions) =>
  definePlugin({ id: 'agent-loop', version: '0.0.0', operations: questionOperations, setup: questionContributions(options) })

/** An agent acting for alice inside a turn of `thread` (run `run-1`), as the agent loop calls its tools. */
const agentIn = (thread: string, runId = 'run-1'): Invocation => ({
  participant: { id: 'agent:coder', kind: 'agent', onBehalfOf: alice.participant },
  scope: { thread },
  correlationId: runId,
})

const withQuestions = <A, E>(options: QuestionsOptions, body: (kernel: KernelShape) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([exposureBase, layoutPlugin(), threadsPlugin, runsPlugin(), inboxPlugin, questionsUnderTest(options)])
    return yield* body(kernel)
  }).pipe(Effect.provide(database), Effect.scoped, Effect.provide(NodeServices.layer))

/** Waits until the question shows up as pending for alice (the asking fiber stored it). */
const pendingOf = (kernel: KernelShape) =>
  Effect.gen(function* () {
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- waits for another fiber's insert, yielding between reads
    while (true) {
      const [first] = yield* kernel.invoke(questionsList, {}).pipe(withInvocation(alice))
      if (first !== undefined) return first
      yield* Effect.yieldNow
    }
  })

describe('questions (ask the user)', () => {
  it.live('an agent asks, the call waits, the user answers, and the agent gets the choice; the inbox shows the question', () =>
    withQuestions({}, kernel =>
      Effect.gen(function* () {
        const thread = yield* createThread(kernel)
        const asking = yield* kernel
          .invoke(questionsAsk, {
            question: 'Which database should the tests use?',
            options: [{ label: 'SQLite (Recommended)', description: 'No setup.' }, { label: 'Postgres' }],
            preview: '<table><tr><td>sqlite</td></tr></table>',
          })
          .pipe(withInvocation(agentIn(thread.id)), Effect.forkScoped)
        const pending = yield* pendingOf(kernel)
        assert.deepStrictEqual([pending.status, pending.askedBy, pending.recipient, pending.threadId], ['pending', 'agent:coder', 'alice', thread.id])

        const inbox = yield* kernel.invoke(inboxList, {}).pipe(withInvocation(alice))
        assert.include(
          inbox.items.map(item => item.title),
          'Question: Which database should the tests use?',
        )

        const byAgent = yield* Effect.flip(kernel.invoke(questionsAnswer, { id: pending.id, selected: ['Postgres'] }).pipe(withInvocation(claude)))
        assert.strictEqual(byAgent._tag, 'QuestionRefused')
        const notAnOption = yield* Effect.flip(kernel.invoke(questionsAnswer, { id: pending.id, selected: ['MySQL'] }).pipe(withInvocation(alice)))
        assert.include(notAnOption.message, 'not an option: MySQL')
        const twice = yield* Effect.flip(
          kernel.invoke(questionsAnswer, { id: pending.id, selected: ['Postgres', 'SQLite (Recommended)'] }).pipe(withInvocation(alice)),
        )
        assert.include(twice.message, 'takes one choice')

        const answered = yield* kernel
          .invoke(questionsAnswer, { id: pending.id, selected: ['Postgres'], custom: 'with the docker compose file' })
          .pipe(withInvocation(alice))
        assert.strictEqual(answered.status, 'answered')
        const outcome = yield* Fiber.join(asking)
        assert.deepStrictEqual([outcome.status, outcome.selected, outcome.custom], ['answered', ['Postgres'], 'with the docker compose file'])
        assert.strictEqual(outcome.note, 'The user answered: Postgres (“with the docker compose file”).')
        assert.deepStrictEqual(yield* kernel.invoke(questionsList, {}).pipe(withInvocation(alice)), [], 'nothing pending any more')

        // The same call asked again (a resumed turn re-runs it) gets the stored answer instead of a second question.
        const again = yield* kernel.invoke(questionsAsk, { question: 'Which database should the tests use?' }).pipe(withInvocation(agentIn(thread.id)))
        assert.deepStrictEqual([again.questionId, again.status], [pending.id, 'answered'])
      }),
    ),
  )

  it.live('an empty answer skips the question; an unanswered one expires with a note the model can act on', () =>
    withQuestions({ pollMillis: 10 }, kernel =>
      Effect.gen(function* () {
        const asking = yield* kernel.invoke(questionsAsk, { question: 'Rename the package?' }).pipe(withInvocation(agentIn('t1')), Effect.forkScoped)
        const pending = yield* pendingOf(kernel)
        yield* kernel.invoke(questionsAnswer, { id: pending.id }).pipe(withInvocation(alice))
        const skipped = yield* Fiber.join(asking)
        assert.deepStrictEqual([skipped.status, skipped.note], ['skipped', 'The user skipped the question: continue without it and do not ask it again.'])

        const expired = yield* kernel.invoke(questionsAsk, { question: 'Anyone there?', timeoutSeconds: 1 }).pipe(withInvocation(agentIn('t1', 'run-2')))
        assert.strictEqual(expired.status, 'expired')
        assert.include(expired.note, 'continue with what the answer does not block')
        const late = yield* Effect.flip(kernel.invoke(questionsAnswer, { id: expired.questionId, custom: 'yes' }).pipe(withInvocation(alice)))
        assert.include(late.message, 'already expired')
      }),
    ),
  )

  it.live('the card under the questions.ask tool row finds its question by call id and answers it', () =>
    withQuestions({}, kernel =>
      Effect.gen(function* () {
        const thread = yield* createThread(kernel)
        // The model step message the agent loop posts before it runs the call.
        yield* kernel
          .invoke(messagesSend, {
            thread: thread.id,
            parts: [
              {
                _tag: 'ToolCall',
                callId: 'call-7',
                tool: 'questions_ask',
                input: { question: '  Ship it today?  ', options: [{ label: 'Yes' }, { label: 'No' }] },
              },
            ],
          })
          .pipe(withInvocation({ ...agentIn(thread.id), correlationId: 'run-9/step:1:model' }))
        const ready = yield* Deferred.make<void>()
        const asking = yield* kernel
          .invoke(questionsAsk, { question: 'Ship it today?', options: [{ label: 'Yes' }, { label: 'No' }] })
          .pipe(withInvocation(agentIn(thread.id, 'run-9')), Effect.ensuring(Deferred.succeed(ready, undefined)), Effect.forkScoped)
        yield* pendingOf(kernel)

        const entries = yield* kernel.invoke(uiContributions, { slot: 'timeline.card:questions.ask' })
        assert.deepStrictEqual(
          entries.map(entry => entry.id),
          ['questions.card'],
        )
        const registry = createRegistry()
        PluginUi.registerContributions({
          registry,
          entries,
          builtins: {},
          invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(alice)),
        })
        const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'timeline.card:questions.ask', id: 'questions.card' })))
        const input = { threadId: thread.id, callId: 'call-7' }
        const started = Option.getOrThrow(body?.init(input) ?? Option.none())
        const [loaded] = yield* Effect.forEach(started.commands, command => command.effect)
        assert.deepNestedInclude(loaded, { 'question.question': 'Ship it today?', 'question.status': 'pending' })
        const shown = Option.getOrThrow(body?.update(started.state, loaded, input) ?? Option.none())
        const picked = Option.getOrThrow(body?.update(shown.state, { _tag: 'Toggled', label: 'Yes' }, input) ?? Option.none())
        assert.deepNestedInclude(picked, { 'state.selected': ['Yes'] })
        const sent = Option.getOrThrow(body?.update(picked.state, { _tag: 'Submitted' }, input) ?? Option.none())
        const [answered] = yield* Effect.forEach(sent.commands, command => command.effect)
        assert.deepNestedInclude(answered, { 'question.status': 'answered' })
        assert.deepStrictEqual((yield* Fiber.join(asking)).selected, ['Yes'])
        yield* Deferred.await(ready)
        assert.strictEqual((yield* kernel.invoke(questionsGet, { threadId: thread.id, callId: 'call-7' })).status, 'answered')
      }),
    ),
  )

  it('keeps every input JSON-Schema encodable, so agents and MCP get the operations as tools', () => {
    for (const operation of questionOperations) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
    }
  })
})
