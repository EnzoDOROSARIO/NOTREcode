import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type ModelsSettings, scriptedModels } from '@notrecode/models'
import { type RunRecord, runsRecord, runsReplay } from '@notrecode/runs'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/** What `step:<n>:routes` stores: each attempted call in ordinal order, and how many past the cap were dropped. */
const RouteReceipt = Schema.Struct({
  attempts: Schema.Array(
    Schema.Struct({
      attempt: Schema.Number,
      rung: Schema.Number,
      model: Schema.String,
      outcome: Schema.Literals(['finished', 'failed', 'interrupted']),
      reason: Schema.NullOr(Schema.String),
      status: Schema.NullOr(Schema.Number),
      nextDelayMillis: Schema.NullOr(Schema.Number),
    }),
  ),
  dropped: Schema.Number,
})
const decodeReceipt = Schema.decodeUnknownSync(RouteReceipt)

/** The receipt the native model step stored under its stable name. */
const receipt = (record: RunRecord, name: string) => {
  const entry = record.entries.find(candidate => candidate.name === name)
  if (entry === undefined) assert.fail(`the run record has no ${name}; it has ${record.entries.map(candidate => candidate.name).join(', ')}`)
  return decodeReceipt(entry.data)
}

const ask = (thread: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'say one word' }] })
    return yield* kernel.invoke(agentRun, { threadId: thread, wait: true })
  })

/** A provider whose every call fails the same way, counting the calls it saw. */
const failing = (provider: string, failure: 'overloaded' | 'server', calls: { hits: number }) =>
  scriptedModels({
    provider,
    models: ['m'],
    turns: [{ fail: failure }],
    repeat: true,
    onPrompt: () => {
      calls.hits += 1
    },
  })

describe('route-attempt receipts on the native model step', () => {
  // Two runtime lifetimes on one home (a live turn, then its replay) and three scripted routes: 4 s alone, past 10 s on
  // a loaded machine.
  it.live(
    'keeps every hop of a chain that rescued the turn, in order, with the wait each one left behind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = { hits: 0 }
        const settings: ModelsSettings = { fallbacks: [['a/m', 'b/m', 'c/m']], retry: { retries: 1, baseDelayMillis: 1, maxDelayMillis: 5 } }
        const providers = [
          failing('a', 'overloaded', calls),
          failing('b', 'server', calls),
          scriptedModels({
            provider: 'c',
            models: ['m'],
            turns: [{ text: ['from c'] }],
            onPrompt: () => {
              calls.hits += 1
            },
          }),
        ]
        const base = { home: dirs.home, workspace: dirs.workspace, agentLoop: { defaultModel: 'a/m' }, turns: [] }

        const first = yield* session(
          { ...base, models: { providers, settings } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'fallback' })).id
            const run = yield* ask(thread)

            assert.deepInclude(run, { started: true, state: 'completed' })
            return { runId: run.runId, record: yield* kernel.invoke(runsRecord, { runId: run.runId }) }
          }),
        )
        assert.strictEqual(calls.hits, 5, 'a and b answered twice each, c once')
        const landed = receipt(first.record, 'step:1:routes')
        assert.deepStrictEqual(
          landed.attempts.map(hit => [hit.rung, hit.attempt, hit.model, hit.outcome, hit.reason, hit.status, hit.nextDelayMillis]),
          [
            [0, 0, 'a/m', 'failed', 'overloaded', 529, 1],
            [0, 1, 'a/m', 'failed', 'overloaded', 529, null],
            [1, 0, 'b/m', 'failed', 'server', 500, 1],
            [1, 1, 'b/m', 'failed', 'server', 500, null],
            [2, 0, 'c/m', 'finished', null, null, null],
          ],
          'each attempted call, its typed reason and the wait it left, in the order the route ran them',
        )
        assert.strictEqual(landed.dropped, 0)
        assert.deepStrictEqual(
          first.record.entries.map(entry => entry.name),
          // The receipt lands when the call settles, before the step records its own inputs.
          ['step:1:routes', 'step:1:model'],
          'the step keeps its own inputs and gains one receipt beside them',
        )

        const replayed = yield* session(
          { ...base, models: { providers, settings } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const report = yield* kernel.invoke(runsReplay, { runId: first.runId })

            return { report, record: yield* kernel.invoke(runsRecord, { runId: first.runId }) }
          }),
        )
        assert.strictEqual(replayed.report.outcome, 'identical', replayed.report.message)
        assert.strictEqual(calls.hits, 5, 'the replay hit no provider')
        assert.deepStrictEqual(replayed.record.entries, first.record.entries, 'the replay wrote no second receipt')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  // Two runtime lifetimes on one home: the failed turn, then the record read again. 3 s alone, past 10 s loaded.
  it.live(
    'keeps the receipt of a step every route failed, though the turn posted no message',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = { hits: 0 }
        const providers = [failing('a', 'overloaded', calls), failing('b', 'server', calls)]
        // One retry per rung: `models` registers its `retry` wrapper only when retries are on, and that wrapper is what
        // reports an attempted call, so `retries: 0` is the one shape that records no route at all.
        const settings: ModelsSettings = { fallbacks: [['a/m', 'b/m']], retry: { retries: 1, baseDelayMillis: 1, maxDelayMillis: 5 } }
        // Waiting out the outage is off (`modelRetry.maxAttempts: 0`): the turn fails, and its receipt is what is left.
        const base = { home: dirs.home, workspace: dirs.workspace, agentLoop: { defaultModel: 'a/m', modelRetry: { maxAttempts: 0 } }, turns: [] }

        const failed = yield* session(
          { ...base, models: { providers, settings } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'no route' })).id
            const run = yield* ask(thread)

            return { run, runId: run.runId, authors: (yield* kernel.invoke(messagesList, { thread, limit: 10 })).messages.map(message => message.author.kind) }
          }),
        )
        assert.deepInclude(failed.run, { state: 'failed' }, 'no route answered, so the turn failed')
        assert.deepStrictEqual(failed.authors, ['human'], 'the model posted no message; the receipt is what the route left')

        const read = yield* session(
          { ...base, models: { providers, settings } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            return yield* kernel.invoke(runsRecord, { runId: failed.runId })
          }),
        )
        assert.deepInclude(read, { recorded: true, runId: failed.runId })
        const landed = receipt(read, 'step:1:routes')
        assert.deepStrictEqual(
          landed.attempts.map(hit => [hit.rung, hit.attempt, hit.model, hit.outcome, hit.reason, hit.status, hit.nextDelayMillis]),
          [
            [0, 0, 'a/m', 'failed', 'overloaded', 529, 1],
            [0, 1, 'a/m', 'failed', 'overloaded', 529, null],
            [1, 0, 'b/m', 'failed', 'server', 500, 1],
            [1, 1, 'b/m', 'failed', 'server', 500, null],
          ],
          'the last hop is the terminal outcome, and no route skipped leaves an entry of its own',
        )
        assert.strictEqual(landed.dropped, 0)
        assert.strictEqual(calls.hits, 4, 'two attempts per route, and the read-only pass hit none')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  // One runtime lifetime with run records off: 2 s alone, past 10 s loaded.
  it.live(
    'stores no receipt when the installation runs with run records off',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin: { runs: { config: { records: false } } } } }))
        const calls = { hits: 0 }
        const answered = yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: 'a/m' },
            turns: [],
            models: {
              providers: [
                failing('a', 'overloaded', calls),
                scriptedModels({
                  provider: 'b',
                  models: ['m'],
                  turns: [{ text: ['from b'] }],
                  onPrompt: () => {
                    calls.hits += 1
                  },
                }),
              ],
              settings: { fallbacks: [['a/m', 'b/m']], retry: { retries: 1, baseDelayMillis: 1, maxDelayMillis: 5 } },
            },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'off' })).id
            const run = yield* ask(thread)

            return { run, record: yield* kernel.invoke(runsRecord, { runId: run.runId }) }
          }),
        )
        assert.deepInclude(answered.run, { state: 'completed' })
        assert.strictEqual(calls.hits, 3, 'the turn ran the same route, retry included, with records off')
        assert.deepInclude(answered.record, { recorded: false, plugins: [], entries: [] })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )
})
