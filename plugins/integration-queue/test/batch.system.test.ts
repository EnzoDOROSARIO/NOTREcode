import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Fiber, Tracer } from 'effect'
import type { CheckDefinition } from '@notrecode/project-checks/contracts'
import { type IntegrationEntry, type IntegrationQueueOptions, integrationsEnqueue } from '../src/contracts.ts'
import { asThread, boot, collect, database, gateTracer, initRepo, jj, platform, preparedThread, runSettled } from './harness.ts'

/**
 * A batch is several queued entries stacked on the target and gated once: one gate run lands all of them, and a batch
 * that fails is bisected so the culprit costs O(log N) gate runs and every other entry still lands. The gate here is a
 * real check command in a scratch jj repository: it is red exactly when `bad.txt` is anywhere in the stacked tree.
 */
const gate = {
  id: 'no-bad',
  command: '/bin/sh',
  args: ['-c', 'if test -f bad.txt; then echo "bad.txt is in the stacked tree"; exit 1; fi'],
}

/** One queued unit: the title of its thread, the file it changes and the description its revision carries. */
const unit = (title: string, file?: string) => ({
  title,
  file: file ?? `${title}.txt`,
  content: `${title}\n`,
  message: `adds ${file ?? `${title}.txt`}`,
})

/**
 * Queues one entry per unit on a paused kernel, then boots a draining one on the same database: the batch the pump
 * claims is exactly what the queue holds when it looks, with no sleep and no race with the enqueues.
 */
const queueThenDrain = (input: {
  readonly filename: string
  readonly root: string
  readonly units: ReadonlyArray<ReturnType<typeof unit>>
  readonly options: IntegrationQueueOptions & { readonly declared?: ReadonlyArray<CheckDefinition> }
}) =>
  Effect.gen(function* () {
    const threads = yield* Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* boot({ filename: input.filename, paused: true })
        const prepared = yield* Effect.forEach(
          input.units,
          current => preparedThread(kernel, { root: input.root, title: current.title, file: current.file, content: current.content, message: current.message }),
          { concurrency: 1 },
        )
        yield* Effect.forEach(prepared, thread => kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id))), {
          discard: true,
          concurrency: 1,
        })

        return prepared
      }).pipe(Effect.provide(platform)),
    )
    const kernel = yield* boot({ filename: input.filename, ...input.options })

    return { kernel, threads }
  })

/** The entry a thread's queue position settled, whatever id the queue minted for it. */
const entryOf = (entries: ReadonlyMap<string, IntegrationEntry>, thread: { readonly id: string } | undefined) =>
  [...entries.values()].find(entry => entry.thread === thread?.id)

/** The settled status of each thread, in the order it was queued: what a batch decided about each entry. */
const statuses = (entries: ReadonlyMap<string, IntegrationEntry>, threads: ReadonlyArray<{ readonly id: string }>) =>
  threads.map(thread => entryOf(entries, thread)?.status ?? 'missing')

/** The entry behind one position of the queue. */
const entryAt = (entries: ReadonlyMap<string, IntegrationEntry>, threads: ReadonlyArray<{ readonly id: string }>, index: number) =>
  entryOf(entries, threads[index])

/** `jj log` of `::main`, newest first: the stack the target ended up carrying. */
const titles = (command: string, root: string) =>
  Effect.map(jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description.first_line() ++ "\\n"'], root), log =>
    log
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0),
  )

describe('integration queue (batches)', () => {
  it.live(
    'lands a batch of four entries in one gate run, on a stack that leaves no bookmark behind',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const { kernel, threads } = yield* queueThenDrain({
          filename: yield* database,
          root,
          units: [unit('one'), unit('two'), unit('three'), unit('four')],
          options: { batchSize: 4, declared: [gate] },
        })

        const watched = yield* collect(kernel, 4)
        const outcome = yield* Fiber.join(watched)

        assert.deepStrictEqual(statuses(outcome.latest, threads), ['landed', 'landed', 'landed', 'landed'], 'one gate run lands every entry')
        assert.deepStrictEqual(gates.gates(), [{ batch: 4, depth: 0 }], 'the whole batch was gated once, at depth 0')
        assert.deepStrictEqual(
          yield* titles(command, root),
          ['adds four.txt', 'adds three.txt', 'adds two.txt', 'adds one.txt', 'base'],
          'the target advanced to the whole stack, in queue order',
        )
        // The run deletes its scratch bookmark as it ends, after the entries settled: wait for the run, not the rows.
        yield* runSettled(kernel, entryAt(outcome.latest, threads, 0)?.runId ?? '')
        const bookmarks = yield* jj(command, ['bookmark', 'list', '-T', 'name ++ "\\n"'], root)
        assert.notInclude(bookmarks, 'merge-queue/staging-', 'the scratch bookmark is deleted when the run ends')
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    90_000,
  )

  it.live(
    'bisects a failed batch to the bad entry in three gate runs and lands the other three',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const { kernel, threads } = yield* queueThenDrain({
          filename: yield* database,
          root,
          units: [unit('one'), unit('two'), unit('three'), unit('four', 'bad.txt')],
          options: { batchSize: 4, declared: [gate] },
        })

        const watched = yield* collect(kernel, 4)
        const outcome = yield* Fiber.join(watched)

        const bad = entryAt(outcome.latest, threads, 3)
        assert.strictEqual(bad?.status, 'refused', bad?.note ?? undefined)
        assert.deepStrictEqual(statuses(outcome.latest, threads.slice(0, 3)), ['landed', 'landed', 'landed'], 'every other entry landed')
        assert.deepStrictEqual([...(bad?.failedChecks ?? [])], ['no-bad'], 'the culprit names the gate that failed')
        assert.include(bad?.note ?? '', 'no-bad')
        assert.include(bad?.note ?? '', 'bad.txt is in the stacked tree', 'the verdict carries the first failing line')
        assert.deepStrictEqual(
          gates.gates(),
          [
            { batch: 4, depth: 0 },
            { batch: 2, depth: 0 },
            { batch: 3, depth: 0 },
          ],
          'the batch, then the halves the bisection probed',
        )
        assert.deepStrictEqual(
          yield* titles(command, root),
          ['adds three.txt', 'adds two.txt', 'adds one.txt', 'base'],
          'the three good entries landed and the bad one did not',
        )
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    90_000,
  )

  it.live(
    'identifies the first entry as the culprit in three gate runs and still lands the rest',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const { kernel, threads } = yield* queueThenDrain({
          filename: yield* database,
          root,
          units: [unit('one', 'bad.txt'), unit('two'), unit('three'), unit('four')],
          options: { batchSize: 4, declared: [gate] },
        })

        const watched = yield* collect(kernel, 4)
        const outcome = yield* Fiber.join(watched)

        const bad = entryAt(outcome.latest, threads, 0)
        assert.strictEqual(bad?.status, 'refused', bad?.note ?? undefined)
        assert.deepStrictEqual(statuses(outcome.latest, threads.slice(1)), ['landed', 'landed', 'landed'])
        assert.deepStrictEqual(
          gates.gates(),
          [
            { batch: 4, depth: 0 },
            { batch: 2, depth: 0 },
            { batch: 1, depth: 0 },
            { batch: 3, depth: 1 },
          ],
          'three probes name the first entry, then the rest is restacked on the moved target and gated once more',
        )
        assert.deepStrictEqual(yield* titles(command, root), ['adds four.txt', 'adds three.txt', 'adds two.txt', 'base'])
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    90_000,
  )

  it.live(
    'takes a conflicting entry out of the batch and lands it alone afterwards',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const { kernel, threads } = yield* queueThenDrain({
          filename: yield* database,
          root,
          units: [unit('one', 'README.md'), unit('two', 'README.md'), unit('three'), unit('four')],
          options: { batchSize: 4, declared: [gate] },
        })

        const watched = yield* collect(kernel, 4)
        const outcome = yield* Fiber.join(watched)

        const conflicted = entryAt(outcome.latest, threads, 1)
        assert.strictEqual(conflicted?.status, 'conflicted', conflicted?.note ?? undefined)
        assert.isAtLeast(conflicted?.conflicts.length ?? 0, 1, 'the entry keeps the conflicting revisions')
        assert.deepStrictEqual(
          [entryAt(outcome.latest, threads, 0)?.status, entryAt(outcome.latest, threads, 2)?.status, entryAt(outcome.latest, threads, 3)?.status],
          ['landed', 'landed', 'landed'],
          'the rest of the batch landed',
        )
        assert.deepStrictEqual(gates.gates(), [{ batch: 3, depth: 0 }], 'the batch gated once, without the conflicting entry')
        assert.deepStrictEqual(yield* titles(command, root), ['adds four.txt', 'adds three.txt', 'adds README.md', 'base'])
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    90_000,
  )

  it.live(
    'a batch of one behaves like a single landing: one gate run per entry, one at a time',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const { kernel, threads } = yield* queueThenDrain({
          filename: yield* database,
          root,
          units: [unit('one'), unit('two')],
          options: { batchSize: 1, declared: [gate] },
        })

        const watched = yield* collect(kernel, 2)
        const outcome = yield* Fiber.join(watched)

        const first = entryAt(outcome.latest, threads, 0)
        const second = entryAt(outcome.latest, threads, 1)
        assert.deepStrictEqual(statuses(outcome.latest, threads), ['landed', 'landed'])
        assert.deepStrictEqual(
          gates.gates(),
          [
            { batch: 1, depth: 0 },
            { batch: 1, depth: 0 },
          ],
          'each entry gated once, alone',
        )
        assert.isAtLeast(second?.startedAt ?? 0, first?.settledAt ?? 0, 'a batch of one still lands one at a time')
        assert.deepStrictEqual(yield* titles(command, root), ['adds two.txt', 'adds one.txt', 'base'])
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    90_000,
  )
})
