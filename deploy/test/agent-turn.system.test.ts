import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { budgetsList, budgetsStatus } from '@notrecode/budgets/contracts'
import { messagesList, Thread } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

const token = 'local-test-token'
const inferenceKey = 'fixture-key-never-a-real-one'
/** The one model this profile calls. */
const model = 'inference/small'
/** Dollars per million tokens, as `AGENT_MODEL_PRICES` writes them: the fake server's own usage prices to a few micros. */
const priceList = { [model]: { input: 0.2, output: 0.6 } }

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const withWorkerd = <A, E>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

/** One call as it answers: the status and the body, so a refusal is read instead of failing the test. */
const call = (worker: DevWorker, id: string, body: Schema.Json, bearer: string = token) =>
  Effect.promise(async () => {
    const response = await worker.fetch(`http://notrecode.local/invoke/${id}`, {
      method: 'POST',
      headers: new Headers({ 'content-type': 'application/json', authorization: `Bearer ${bearer}` }),
      body: JSON.stringify(body),
    })
    return { status: response.status, text: await response.text() }
  })

/** Calls one operation over the authenticated HTTP surface; a refusal fails the test with the worker's own words. */
const invoke = (worker: DevWorker, id: string, body: Schema.Json) =>
  Effect.flatMap(call(worker, id, body), ({ status, text }) => {
    assert.strictEqual(status, 200, `${id}: ${text}`)
    return Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(text)
  })

const chunk = (fields: Schema.JsonObject) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'small', ...fields })}\n\n`
const answer = [
  chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello from ' }, finish_reason: null }] }),
  chunk({ choices: [{ index: 0, delta: { content: 'the edge' }, finish_reason: null }] }),
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } }),
  'data: [DONE]\n\n',
].join('')

/** What the fake model answers when the turn's agent may call a tool: one call, then the loop asks again for the answer. */
const toolCall = [
  chunk({
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          content: '',
          tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'budgets.list', arguments: '{}' } }],
        },
        finish_reason: null,
      },
    ],
  }),
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 } }),
  'data: [DONE]\n\n',
].join('')

const ChatBody = Schema.Struct({
  model: Schema.String,
  stream: Schema.Boolean,
  tools: Schema.optionalKey(Schema.Array(Schema.Json)),
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Json })),
})

/** A real HTTP server on this machine that speaks the OpenAI chat protocol and keeps what each request carried. */
const inferenceServer = (options: { readonly failFirst?: boolean; readonly toolFirst?: boolean } = {}) =>
  Effect.gen(function* () {
    const received: Array<{ readonly url: string; readonly authorization: string | undefined; readonly body: typeof ChatBody.Type }> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const body = yield* Effect.flatMap(request.json, Schema.decodeUnknownEffect(ChatBody))
          const first = received.length === 0
          received.push({ url: request.url, authorization: request.headers['authorization'], body })
          if (first && options.failFirst === true) return HttpServerResponse.text('upstream refused this one', { status: 500 })
          // The first request of a turn that may use a tool is answered with a tool call, so the loop asks once more.
          if (first && options.toolFirst === true) return HttpServerResponse.text(toolCall, { contentType: 'text/event-stream' })

          return HttpServerResponse.text(answer, { contentType: 'text/event-stream' })
        }),
      )

      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl, received }
  })

/** The variables every case shares, and the ones it adds: opting in, its limits, its prices. */
const variables = (inferenceUrl: string, extra: Readonly<Record<string, string>>) => ({
  NOTRECODE_TOKEN: token,
  INFERENCE_URL: inferenceUrl,
  INFERENCE_KEY: inferenceKey,
  ...extra,
})

/** The limits a deployment that may run the loop sets: ten calls and a dollar a day, one minute a run. */
const runningLimits = {
  NOTRECODE_AGENT_LOOP: 'on',
  AGENT_MAX_CALLS: '10',
  AGENT_MAX_SPEND_USD: '1',
  AGENT_MAX_TURN_MINUTES: '1',
  AGENT_MODEL_PRICES: JSON.stringify(priceList),
}

interface Prepared {
  readonly config: string
  readonly persist: string
}

/** Bundles the profile once for this test and writes its wrangler config: one Durable Object class, SQLite, no containers. */
const prepare = Effect.fn('prepare')(function* (options: {
  readonly label: string
  readonly inferenceUrl: string
  readonly vars: Readonly<Record<string, string>>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: `notrecode-${options.label}-` })
  const entry = yield* path.fromFileUrl(new URL('./fixtures/agent-turn/worker.ts', import.meta.url))
  const bundle = yield* bundleWorker({ entry, file: path.join(directory, 'worker.js'), minify: true })
  const nodeModules = [...new Set(bundle.imports.filter(id => id.startsWith('node:')))].toSorted()
  const size = Number((yield* fs.stat(path.join(directory, 'worker.js'))).size)
  yield* Effect.logInfo('agent worker bundle', { bytes: size, nodeModules })
  const config = path.join(directory, 'wrangler.json')
  yield* fs.writeFileString(
    config,
    JSON.stringify({
      name: 'agent-profile',
      main: 'worker.js',
      compatibility_date: '2026-11-01',
      no_bundle: true,
      durable_objects: { bindings: [{ name: 'THREADS', class_name: 'AgentTurnObject' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['AgentTurnObject'] }],
      vars: variables(options.inferenceUrl, options.vars),
    }),
  )

  return { config, persist: path.join(directory, 'state') } satisfies Prepared
})

/** What one turn leaves in the thread, and the run it reports. */
const runTurn = (worker: DevWorker, options: { readonly thread: string; readonly text: string }) =>
  Effect.gen(function* () {
    const ran = yield* Effect.flatMap(
      invoke(worker, 'agent.run', {
        threadId: options.thread,
        agent: 'default',
        message: { parts: [{ _tag: 'Text', text: options.text }] },
        wait: true,
      }),
      Schema.decodeUnknownEffect(agentRun.output),
    )
    const messages = yield* Effect.flatMap(invoke(worker, 'messages.list', { thread: options.thread }), Schema.decodeUnknownEffect(messagesList.output))
    const texts = messages.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

    return { ran, messages, texts }
  })

/**
 * One turn as it answers, without failing the test: `state` says whether the turn ran, which the status alone does not.
 * `agent.run` answers 200 for a run it refused, and a refusal is read from the run the answer names.
 */
const attemptTurn = (worker: DevWorker, options: { readonly thread: string; readonly text: string }) =>
  Effect.gen(function* () {
    const answered = yield* call(worker, 'agent.run', {
      threadId: options.thread,
      agent: 'default',
      message: { parts: [{ _tag: 'Text', text: options.text }] },
      wait: true,
    })
    const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(agentRun.output))(answered.text).pipe(Effect.option)
    const runId = Option.isSome(decoded) ? decoded.value.runId : undefined
    const state = Option.isSome(decoded) ? decoded.value.state : 'no run in the answer'
    // A run that did not finish says why: its own reason and who stopped it, read from the run rather than guessed here.
    const words = runId === undefined || state === 'completed' ? undefined : yield* runWords(worker, runId)

    return { status: answered.status, text: answered.text, state, runId, reason: words?.reason ?? null, stoppedBy: words?.stoppedBy ?? null }
  })

/** One answer in one line, for a failure that must carry what actually happened. */
const shownOf = (answer: { readonly state: string; readonly stoppedBy?: string | null; readonly reason?: string | null; readonly text: string }) =>
  `${answer.state}${answer.stoppedBy == null ? '' : ` by ${answer.stoppedBy}`}${answer.reason == null ? '' : `: ${answer.reason.slice(0, 160)}`}`

/** The words a run keeps about stopping: its own reason, and who stopped it. */
const RunWords = Schema.Struct({
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  stoppedBy: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
})

/** What a run says about stopping: its reason and who stopped it, as `runs.get` reports them. */
const runWords = (worker: DevWorker, runId: string) =>
  Effect.gen(function* () {
    const answered = yield* call(worker, 'runs.get', { runId })
    const words = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RunWords))(answered.text).pipe(
      Effect.orElseSucceed(() => ({ reason: null, stoppedBy: null })),
    )

    return { reason: words.reason ?? null, stoppedBy: words.stoppedBy?.id ?? null }
  })

/**
 * Waits until a budget's recorded spend reaches `spent`: usage facts project into the budget a tick after the call that
 * spent them, so a second call made in the same breath would read the total before it moved.
 */
const waitForSpend = (worker: DevWorker, options: { readonly id: string; readonly spent: number }) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const statuses = yield* Effect.flatMap(invoke(worker, 'budgets.status', { id: options.id }), Schema.decodeUnknownEffect(budgetsStatus.output))
      const status = statuses.find(entry => entry.id === options.id)
      if (status !== undefined && status.spent >= options.spent) return yield* Effect.void
      // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the projection runs inside the object, which signals nothing to this process; the poll bound replaces that signal
      yield* Effect.sleep('50 millis')
    }
    return yield* Effect.die(`budget ${options.id} never recorded ${options.spent} spent`)
  })

describe('Cloudflare profile: the agent loop in a Durable Object', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'answers one turn through an OpenAI-compatible address and keeps it across a restart without asking the model again',
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({ label: 'agent-turn', inferenceUrl: inference.baseUrl, vars: runningLimits })

          const first = yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'On the edge' }), Schema.decodeUnknownEffect(Thread))
              const turn = yield* runTurn(worker, { thread: thread.id, text: 'Say hello' })

              return { thread: thread.id, ...turn }
            }),
          )

          assert.strictEqual(first.ran.state, 'completed')
          assert.deepStrictEqual(first.texts, ['Say hello', 'Hello from the edge'])
          assert.lengthOf(inference.received, 1)
          const [request] = inference.received
          assert.deepInclude(request, { url: '/chat/completions', authorization: `Bearer ${inferenceKey}` })
          assert.strictEqual(request?.body.model, 'small')
          assert.isTrue(request?.body.stream)
          assert.isEmpty(request?.body.tools ?? [], 'the turn offers the model no tool')

          const kept = yield* withWorkerd(prepared, worker =>
            Effect.flatMap(invoke(worker, 'messages.list', { thread: first.thread }), Schema.decodeUnknownEffect(messagesList.output)),
          )
          assert.deepStrictEqual(kept, first.messages)
          assert.lengthOf(inference.received, 1, 'a new instance reads the answer from its database, and pays for nothing again')
        }),
      // Two local workerd boots and a fresh bundle of the whole loop.
      30_000,
    )

    it.effect(
      'serves threads and no agent operation while the deployment has not turned the loop on',
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({ label: 'agent-off', inferenceUrl: inference.baseUrl, vars: {} })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'Threads only' }), Schema.decodeUnknownEffect(Thread))
              const refused = yield* call(worker, 'agent.run', { threadId: thread.id, agent: 'default', message: { parts: [] }, wait: true })
              assert.notStrictEqual(refused.status, 200, 'a deployment that did not opt in runs no turn')
              assert.include(refused.text, 'agent.run is not exposed by this server')
              assert.isEmpty(inference.received)
            }),
          )
        }),
      30_000,
    )

    it.effect(
      'refuses to start the loop until every limit is set, and names each setting to the token only',
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({
            label: 'agent-unfinished',
            inferenceUrl: inference.baseUrl,
            // A meter that cannot serve, given a value nobody should ever read back: the price table is echoed nowhere.
            vars: { NOTRECODE_AGENT_LOOP: 'on', AGENT_MODEL_PRICES: `{"${model}":` },
          })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const refused = yield* call(worker, 'threads.create', { title: 'Nothing runs yet' })
              assert.strictEqual(refused.status, 503, refused.text)
              for (const setting of ['AGENT_MAX_CALLS', 'AGENT_MAX_SPEND_USD', 'AGENT_MAX_TURN_MINUTES', 'AGENT_MODEL_PRICES'])
                assert.include(refused.text, setting, `the refusal names ${setting}`)
              assert.notInclude(refused.text, inferenceKey, 'a key is never repeated')
              assert.notInclude(refused.text, `{"${model}":`, 'a value that could not be read is never repeated')

              const stranger = yield* call(worker, 'threads.create', { title: 'Nothing runs yet' }, 'not-the-token')
              assert.strictEqual(stranger.status, 401, 'a stranger gets the answer they get today')
              assert.notInclude(stranger.text, 'AGENT_', 'and nothing about the settings')
              assert.isEmpty(inference.received, 'no limit, no model call')
            }),
          )
        }),
      30_000,
    )

    it.effect(
      'counts a call that failed once, and never as free',
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer({ failFirst: true })
          const prepared = yield* prepare({ label: 'agent-failed-call', inferenceUrl: inference.baseUrl, vars: { ...runningLimits, AGENT_MAX_CALLS: '1' } })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'One failed call' }), Schema.decodeUnknownEffect(Thread))
              const failed = yield* runTurn(worker, { thread: thread.id, text: 'Say hello' })
              assert.notStrictEqual(failed.ran.state, 'completed', 'the model refused, so the turn did not finish')
              assert.deepStrictEqual(failed.texts, ['Say hello'], 'and nothing was written back')
              assert.lengthOf(inference.received, 1)
              const second = yield* call(worker, 'agent.run', {
                threadId: thread.id,
                agent: 'default',
                message: { parts: [{ _tag: 'Text', text: 'Again' }] },
                wait: true,
              })
              assert.notStrictEqual(second.text.includes('"completed"'), true, 'the day is spent, and the next turn does not run as if it were not')
              assert.lengthOf(inference.received, 1, 'nothing leaves for the model a second time')
            }),
          )
        }),
      30_000,
    )

    it.effect(
      'refuses the next call once one answered and could not be recorded, instead of spending on uncounted',
      () =>
        Effect.gen(function* () {
          // The meter is the fixture's own, broken: the model answers, and nothing can be written about it.
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({
            label: 'agent-broken-meter',
            inferenceUrl: inference.baseUrl,
            vars: { ...runningLimits, AGENT_MAX_CALLS: '5', AGENT_USAGE_FAILS: 'on' },
          })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'Nothing is recorded' }), Schema.decodeUnknownEffect(Thread))
              // The answer still arrives; what could not be written is the row that would have counted it.
              const first = yield* attemptTurn(worker, { thread: thread.id, text: 'Say hello' })
              assert.strictEqual(first.state, 'completed', `the turn answers: ${shownOf(first)}`)
              assert.lengthOf(inference.received, 1, 'the model was asked once')

              const second = yield* attemptTurn(worker, { thread: thread.id, text: 'Again' })

              assert.notStrictEqual(second.state, 'completed', `the next call is refused, because nothing was counted: ${shownOf(second)}`)
              assert.include(`${second.reason ?? ''} ${second.text}`, 'could not be recorded', `and says why: ${shownOf(second)}`)
              assert.lengthOf(inference.received, 1, 'nothing leaves for the model while nothing is counted')
            }),
          )
        }),
      30_000,
    )

    it.effect(
      "refuses a call when the meter's own record cannot be read, rather than guessing",
      () =>
        Effect.gen(function* () {
          // The meter's record is taken away once the app is built, so nobody can tell whether a call was spent and left
          // uncounted.
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({ label: 'agent-meter-unreadable', inferenceUrl: inference.baseUrl, vars: runningLimits })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'The meter is gone' }), Schema.decodeUnknownEffect(Thread))
              const dropped = yield* Effect.promise(() => worker.fetch('http://notrecode.local/drop-meter'))
              assert.strictEqual(dropped.status, 200, 'the meter record is gone')
              const turn = yield* attemptTurn(worker, { thread: thread.id, text: 'Say hello' })

              assert.notStrictEqual(turn.state, 'completed', `the call is refused, not guessed: ${shownOf(turn)}`)
              assert.include(`${turn.reason ?? ''} ${turn.text}`, 'could not be read', `and says why: ${shownOf(turn)}`)
              assert.isEmpty(inference.received, 'the model is never asked')
            }),
          )
        }),
      30_000,
    )

    it.effect(
      'the limits in force are the ones the deployment set',
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({
            label: 'agent-limits',
            inferenceUrl: inference.baseUrl,
            vars: { ...runningLimits, AGENT_MAX_CALLS: '7', AGENT_MAX_SPEND_USD: '2.5', AGENT_MAX_TURN_MINUTES: '3' },
          })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const entries = yield* Effect.flatMap(invoke(worker, 'budgets.list', {}), Schema.decodeUnknownEffect(budgetsList.output))
              const found = entries.map(({ budget }) => ({ id: budget.id, metric: budget.metric, window: budget.window, limit: budget.limit }))
              assert.deepInclude(found, { id: 'agent-calls-a-day', metric: 'calls', window: 'day', limit: 7 })
              assert.deepInclude(found, { id: 'agent-spend-a-day', metric: 'costMicros', window: 'day', limit: 2_500_000 })
              assert.deepInclude(found, { id: 'agent-turn-time', metric: 'wallMillis', window: 'run', limit: 180_000 })
            }),
          )
        }),
      30_000,
    )

    it.effect(
      "lets only one of two turns started in the same breath take the day's last call, and refuses the other by name",
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({ label: 'agent-calls-race', inferenceUrl: inference.baseUrl, vars: { ...runningLimits, AGENT_MAX_CALLS: '1' } })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const one = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'First to ask' }), Schema.decodeUnknownEffect(Thread))
              const two = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'Second to ask' }), Schema.decodeUnknownEffect(Thread))
              const answers = yield* Effect.all(
                [attemptTurn(worker, { thread: one.id, text: 'Say hello' }), attemptTurn(worker, { thread: two.id, text: 'Say hello' })],
                { concurrency: 'unbounded' },
              )
              const ran = answers.filter(answer => answer.state === 'completed')
              const refused = answers.filter(answer => answer.state !== 'completed')
              const shown = `${answers.map(shownOf).join(' | ')} | asked=${inference.received.length}`

              assert.lengthOf(inference.received, 1, `one call left, so the model is asked once: ${shown}`)
              assert.lengthOf(ran, 1, `exactly one of the two turns ran: ${shown}`)
              assert.lengthOf(refused, 1, `the other is refused: ${shown}`)
              // A refused turn answers 200 with its run; the words are the run's own reason.
              assert.include(`${refused[0]?.reason ?? ''} ${refused[0]?.text ?? ''}`, 'agent-calls-a-day', `the refusal names the limit: ${shown}`)
            }),
          )
        }),
      30_000,
    )

    it.effect(
      "stops a second turn once the day's calls are used, naming the limit",
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({ label: 'agent-calls', inferenceUrl: inference.baseUrl, vars: { ...runningLimits, AGENT_MAX_CALLS: '1' } })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'One call a day' }), Schema.decodeUnknownEffect(Thread))
              const first = yield* runTurn(worker, { thread: thread.id, text: 'Say hello' })
              assert.deepStrictEqual(first.texts, ['Say hello', 'Hello from the edge'])
              yield* waitForSpend(worker, { id: 'agent-calls-a-day', spent: 1 })
              const second = yield* call(worker, 'agent.run', {
                threadId: thread.id,
                agent: 'default',
                message: { parts: [{ _tag: 'Text', text: 'Again' }] },
                wait: true,
              })
              assert.include(second.text, 'agent-calls-a-day')
              assert.lengthOf(inference.received, 1, 'the model is asked once, never twice')
            }),
          )
        }),
      30_000,
    )

    it.effect(
      "gives every model call of one turn its own place, so a turn of two calls spends two of the day's",
      () =>
        Effect.gen(function* () {
          // The turn's agent may read the limits, so the fake model can ask for a tool and the loop calls it again.
          const inference = yield* inferenceServer({ toolFirst: true })
          const prepared = yield* prepare({
            label: 'agent-calls-in-one-turn',
            inferenceUrl: inference.baseUrl,
            vars: { ...runningLimits, AGENT_MAX_CALLS: '2', AGENT_TOOLS: 'budgets.list' },
          })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'Two calls in one turn' }), Schema.decodeUnknownEffect(Thread))
              const first = yield* attemptTurn(worker, { thread: thread.id, text: 'Say hello' })
              assert.strictEqual(first.state, 'completed', `the turn of two calls runs: ${shownOf(first)}`)
              assert.lengthOf(inference.received, 2, 'the model is asked for the tool call and then for the answer')
              assert.isTrue(
                inference.received[1]?.body.messages.some(message => message.role === 'tool') ?? false,
                `the second request carries what the tool answered: ${JSON.stringify(inference.received[1]?.body.messages)}`,
              )

              const second = yield* attemptTurn(worker, { thread: thread.id, text: 'Again' })
              assert.notStrictEqual(second.state, 'completed', `the day is spent, so the next turn stops: ${shownOf(second)}`)
              assert.include(second.text, 'agent-calls-a-day', `the refusal names the limit: ${shownOf(second)}`)
              assert.lengthOf(inference.received, 2, 'and the model is not asked a third time')
            }),
          )
        }),
      30_000,
    )

    it.effect(
      "refuses a model call the day's dollars cannot pay for, before the model is asked",
      () =>
        Effect.gen(function* () {
          const inference = yield* inferenceServer()
          const prepared = yield* prepare({
            label: 'agent-spend',
            inferenceUrl: inference.baseUrl,
            // Two micro-dollars a day cannot pay for one call, whose own estimate is thousands of micro-dollars.
            vars: { ...runningLimits, AGENT_MAX_SPEND_USD: '0.000002' },
          })

          yield* withWorkerd(prepared, worker =>
            Effect.gen(function* () {
              const thread = yield* Effect.flatMap(invoke(worker, 'threads.create', { title: 'Two micros a day' }), Schema.decodeUnknownEffect(Thread))
              const first = yield* runTurn(worker, { thread: thread.id, text: 'Say hello' })
              assert.notStrictEqual(first.ran.state, 'completed', 'the turn stops at the call it cannot pay for')
              assert.deepStrictEqual(first.texts, ['Say hello'], 'the model wrote nothing, because it was never asked')
              assert.isEmpty(inference.received, 'the limit holds before the request leaves')
            }),
          )
        }),
      30_000,
    )
  })
})
