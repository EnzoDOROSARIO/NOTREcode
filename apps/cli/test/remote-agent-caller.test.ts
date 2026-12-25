import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn, startCli } from '@notrecode/cli-testing'
import { scratch, withScript } from '@notrecode/cli-testing/scratch'
import { Effect, Schema } from 'effect'

/**
 * `notre … --remote` from an agent's shell reaches the server with the owner's token, so the server must be told that an
 * agent asks: what only a person may do (approve, answer, send in their own name) is refused exactly as in this process.
 */

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Runs = Schema.fromJsonString(Schema.Array(Schema.Struct({ runId: Schema.String, state: Schema.String })))
const Asked = Schema.fromJsonString(Schema.Struct({ questionId: Schema.String }))
const Ref = Schema.Struct({ id: Schema.String, kind: Schema.String })
const Sent = Schema.fromJsonString(Schema.Struct({ author: Ref, onBehalfOf: Schema.NullOr(Ref) }))

/** A turn whose only step is an edit: it parks on the tool approval. */
const parking = [{ toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] }]

describe("a --remote command from an agent's shell", () => {
  it.live(
    "approves nothing, answers nothing and sends as the agent, where the person's own shell does all three",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        const script = yield* withScript(dirs, parking)
        const notre = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
          runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...script, ...env } })
        const operation = (id: string, input: Schema.Json, env?: Readonly<Record<string, string>>) =>
          notre(['ops', 'run', id, JSON.stringify(input), '--json', '--remote'], env)

        const parked = yield* notre(['chat', 'new', 'rename hello'])
        assert.isFalse(parked.success, parked.output)
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env: script })
        yield* server.nextLine

        const thread = (yield* Schema.decodeUnknownEffect(Created)((yield* operation('threads.create', { title: 'Turn' })).stdout)).id
        const turn = { NOTRE_THREAD_ID: thread, NOTRE_AGENT_ID: 'agent:executor', NOTRE_HOME: dirs.home }

        const waiting = Effect.gen(function* () {
          const runs = yield* Schema.decodeUnknownEffect(Runs)((yield* notre(['runs', 'list', '--json', '--remote'])).stdout)

          return runs.find(run => run.state === 'waitingApproval')?.runId
        })
        const run = (yield* waiting) ?? ''
        assert.isNotEmpty(run, 'the edit parked a run on its approval')
        const approval = yield* operation('runs.approve', { runId: run }, turn)
        const asked = yield* operation('questions.ask', { questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }] }], threadId: thread, wait: false })
        const question = (yield* Schema.decodeUnknownEffect(Asked)(asked.stdout)).questionId
        const answered = yield* operation('questions.answer', { id: question, selected: ['Yes'] }, turn)

        const send = (env?: Readonly<Record<string, string>>) =>
          Effect.flatMap(operation('messages.send', { thread, parts: [{ _tag: 'Text', text: 'hello' }] }, env), result =>
            Schema.decodeUnknownEffect(Sent)(result.stdout),
          )
        const fromTurn = yield* send(turn)
        // Read together, so a server that takes the agent for the person shows all three at once.
        assert.deepStrictEqual(
          { approved: approval.success, answered: answered.success, sentAs: fromTurn.author.kind },
          { approved: false, answered: false, sentAs: 'agent' },
        )
        assert.include(approval.failure?.message, 'agents cannot approve runs')
        assert.strictEqual(yield* waiting, run, 'the run still waits for the person')
        assert.include(answered.failure?.message, 'a person’s decision')

        const fromPerson = yield* send()
        assert.deepStrictEqual(fromTurn.author, { id: 'agent:executor', kind: 'agent' })
        assert.strictEqual(fromTurn.onBehalfOf?.id, fromPerson.author.id)
        assert.strictEqual(fromPerson.author.kind, 'human')

        // A shell that carries the thread alone is asked about on the server; a thread nobody knows is an agent all the same.
        const threadOnly = yield* send({ NOTRE_THREAD_ID: thread, NOTRE_HOME: dirs.home })
        assert.strictEqual(threadOnly.author.kind, 'agent')
        const madeUp = yield* operation('questions.answer', { id: question, selected: ['Yes'] }, { NOTRE_THREAD_ID: 'nowhere', NOTRE_HOME: dirs.home })
        assert.include(madeUp.failure?.message, 'a person’s decision')

        // A login link signs its reader in as the owner: `notre serve` beside a running server prints one to the person alone.
        assert.notInclude((yield* notre(['serve'], turn)).output, 'one use')
        assert.include((yield* notre(['serve'])).output, 'one use')

        // The person's own shell still does all of it.
        const byPerson = yield* operation('questions.answer', { id: question, selected: ['Yes'] })
        assert.isTrue(byPerson.success, byPerson.output)
        const approved = yield* operation('runs.approve', { runId: run })
        assert.isTrue(approved.success, approved.output)
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    // One scripted turn, one served runtime and a dozen commands against it, each a CLI boot in this process.
    90_000,
  )
})
