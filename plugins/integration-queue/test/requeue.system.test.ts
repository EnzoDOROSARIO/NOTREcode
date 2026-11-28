import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { messagesList } from '@maocode/threads/contracts'
import { type CheckDefinition, checksRuns } from '@maocode/project-checks/contracts'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import { integrationsEnqueue, integrationsList } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, jj, platform, preparedThread, runSettled } from './harness.ts'

/**
 * A moved base is the queue's most common loss: the rebase sees one base, the landing another, and the work is thrown
 * away with a recovery a person has to type. These run the real pipeline against a real repository whose `main` moves
 * between the rebase and the landing, through the project's own declared check — the only place the queue cannot
 * predict.
 */

/** A path outside every repository the suite creates: the moving check marks it so it moves the base exactly once. */
const markerPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-requeue-' }), 'marker')
})

/** A commit `main` can move to without rewriting anything: described on top of it, then left beside it. */
const moveCommit = (command: string, root: string, message: string) =>
  Effect.gen(function* () {
    yield* jj(command, ['new', 'main', '-m', message], root)
    const change = yield* jj(command, ['log', '--no-graph', '-r', '@', '-T', 'change_id.shortest(12)'], root)
    yield* jj(command, ['new'], root)
    return change.trim()
  })

/** A declared check that moves `main` onto `change` on its first run only: the base moves between rebase and land. */
const movesBaseOnce = (input: { readonly marker: string; readonly change: string }): CheckDefinition => ({
  id: 'move-main',
  command: '/bin/sh',
  args: ['-c', 'test -f "$1" || { jj --no-pager --ignore-working-copy bookmark set main -r "$2" && touch "$1"; }', 'move-main', input.marker, input.change],
})

/** A declared check that fails its first run and passes every later one: a transient failure, not a real one. */
const failsOnce = (marker: string): CheckDefinition => ({
  id: 'flaky',
  command: '/bin/sh',
  args: ['-c', 'test -f "$1" && exit 0; touch "$1"; exit 1', 'flaky', marker],
})

/** A declared check that always fails: the isolated rerun must not turn it into a pass. */
const alwaysFails: CheckDefinition = { id: 'always-bad', command: '/bin/sh', args: ['-c', 'exit 1'] }

/** A declared check that moves `main` onto the next commit of `changes` on every run: the base never holds still. */
const movesBaseEveryRun = (input: { readonly counter: string; readonly changes: ReadonlyArray<string> }): CheckDefinition => ({
  id: 'move-main',
  command: '/bin/sh',
  args: [
    '-c',
    'n=$(cat "$1" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$1"; jj --no-pager --ignore-working-copy bookmark set main --allow-backwards -r "$(echo "$2" | cut -d" " -f"$n")"',
    'move-main',
    input.counter,
    input.changes.join(' '),
  ],
})

const mainCommit = (command: string, root: string) => Effect.map(jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root), text => text.trim())

describe('integration queue (requeue)', () => {
  it.live(
    'a base that moved between the rebase and the landing requeues the entry, which lands on the next attempt',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const change = yield* moveCommit(command, root, 'chore: move the base')
        const before = yield* mainCommit(command, root)
        const kernel = yield* boot({ filename: yield* database, declared: [movesBaseOnce({ marker: yield* markerPath, change })] })
        const thread = yield* preparedThread(kernel, { root, title: 'requeue', file: 'r.txt', content: 'r\n', message: 'adds r.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed', entry?.note ?? undefined)
        assert.strictEqual(entry?.attempts, 2, 'the moved base requeued the entry instead of settling it failed')
        assert.notStrictEqual(yield* mainCommit(command, root), before, 'the second attempt landed the thread')
        const listed = yield* kernel.invoke(integrationsList, { thread: thread.id })
        assert.deepStrictEqual(
          listed.map(current => current.status),
          ['landed'],
          'one entry, landed: a requeue is not a second entry',
        )
      }).pipe(Effect.provide(platform)),
    90_000,
  )

  it.live(
    'a check that fails once is rerun alone, and the entry lands with a flake note',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, declared: [failsOnce(yield* markerPath)] })
        const thread = yield* preparedThread(kernel, { root, title: 'flaky', file: 'f.txt', content: 'f\n', message: 'adds f.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed', entry?.note ?? undefined)
        assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['flaky'], 'the entry names the check that flaked')
        assert.include(entry?.note ?? '', 'landed with a flake: flaky', 'the landing says the pass came after a rerun')
        const receipts = yield* kernel.invoke(checksRuns, { threadId: thread.id })
        assert.deepStrictEqual(receipts.map(receipt => receipt.status).reverse(), ['failed', 'passed'], 'the batch failed, the isolated rerun passed')
        assert.deepStrictEqual(
          receipts[0]?.results.map(result => result.checkId),
          ['flaky'],
          'the rerun ran the failed check alone, not the whole batch again',
        )
      }).pipe(Effect.provide(platform)),
    90_000,
  )

  it.live(
    'a check that fails alone too refuses the landing after one rerun',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, declared: [alwaysFails] })
        const before = yield* mainCommit(command, root)
        const thread = yield* preparedThread(kernel, { root, title: 'red', file: 'x.txt', content: 'x\n', message: 'adds x.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'refused', 'one rerun, then the landing refuses: never a third try')
        assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['always-bad'])
        assert.strictEqual(yield* mainCommit(command, root), before, 'the base did not move')
        const receipts = yield* kernel.invoke(checksRuns, { threadId: thread.id })
        assert.deepStrictEqual(
          receipts.map(receipt => receipt.status),
          ['failed', 'failed'],
          'the batch and the isolated rerun both failed',
        )
        assert.strictEqual(entry?.checkRunId, receipts[0]?.id, 'the entry points at the receipt that decided it')
      }).pipe(Effect.provide(platform)),
    90_000,
  )

  it.live(
    'a landing posts its success to the thread, not only a parking',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database })
        const thread = yield* preparedThread(kernel, { root, title: 'notify', file: 'n.txt', content: 'n\n', message: 'adds n.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed', entry?.note ?? undefined)
        // The notification is journaled after the entry settles: wait for the run, not for the settled event.
        yield* runSettled(kernel, entry?.runId ?? '')
        const page = yield* kernel.invoke(messagesList, { thread: thread.id, order: 'desc', limit: 20 })
        const text = page.messages
          .filter(message => message.author.id === 'service:integrations')
          .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
          .join('\n')
        assert.include(text, `Integration ${entry?.id.slice(0, 8) ?? ''} onto main landed`, 'the thread is told it landed')
      }).pipe(Effect.provide(platform)),
    90_000,
  )

  it.live(
    'a base that keeps moving settles the entry failed once the attempt bound is reached',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const changes = [yield* moveCommit(command, root, 'chore: move once'), yield* moveCommit(command, root, 'chore: move twice')]
        const counter = yield* markerPath
        const kernel = yield* boot({ filename: yield* database, declared: [movesBaseEveryRun({ counter, changes })] })
        const thread = yield* preparedThread(kernel, { root, title: 'moving', file: 'm.txt', content: 'm\n', message: 'adds m.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'failed', 'a base that never holds still is not retried forever')
        assert.strictEqual(entry?.attempts, 2, 'the attempt bound is two attempts, then the entry parks for a person')
        assert.include(entry?.note ?? '', 'its base moved under all 2 attempt(s)', 'the note says why it could not land')
      }).pipe(Effect.provide(platform)),
    90_000,
  )
})
