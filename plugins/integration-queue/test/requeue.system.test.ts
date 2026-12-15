import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type CheckDefinition, checksRuns } from '@notrecode/project-checks/contracts'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import { integrationsEnqueue, integrationsList } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, jj, platform, preparedThread } from './harness.ts'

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

  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-requeue-' }), 'marker')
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

/** A declared check that fails its first run and passes every later one: a red no runner watchdog explains. */
const failsOnce = (marker: string): CheckDefinition => ({
  id: 'flaky',
  command: '/bin/sh',
  args: ['-c', 'test -f "$1" && exit 0; touch "$1"; exit 1', 'flaky', marker],
})

/** A declared check that always fails. */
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
    'a check that fails once is not rerun unless its red is a proven timeout, so the landing refuses',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const before = yield* mainCommit(command, root)
        const kernel = yield* boot({ filename: yield* database, declared: [failsOnce(yield* markerPath)] })
        const thread = yield* preparedThread(kernel, { root, title: 'flaky', file: 'f.txt', content: 'f\n', message: 'adds f.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'refused', 'a red that is not a proven timeout is never turned into a flake')
        assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['flaky'], 'the entry names the check that failed')
        assert.strictEqual(yield* mainCommit(command, root), before, 'the base did not move')
        const receipts = yield* kernel.invoke(checksRuns, { threadId: thread.id })
        assert.deepStrictEqual(
          receipts.map(receipt => receipt.status),
          ['failed'],
          'one run: the check that would pass a second time was not rerun',
        )
      }).pipe(Effect.provide(platform)),
    90_000,
  )

  it.live(
    'a check that always fails refuses the landing without a rerun',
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
        assert.strictEqual(entry?.status, 'refused')
        assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['always-bad'])
        assert.strictEqual(yield* mainCommit(command, root), before, 'the base did not move')
        const receipts = yield* kernel.invoke(checksRuns, { threadId: thread.id })
        assert.deepStrictEqual(
          receipts.map(receipt => receipt.status),
          ['failed'],
          'the batch failed and nothing reran it',
        )
        assert.strictEqual(entry?.checkRunId, receipts[0]?.id, 'the entry points at the receipt that decided it')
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
