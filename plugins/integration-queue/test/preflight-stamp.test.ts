import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Path, type Scope } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { PreflightStamps, preflightIntake } from '../src/landing-preflight.ts'
import { always, type Answering, answeredPrograms, memoryHistory } from './answered-programs.ts'

/**
 * The enqueue's preflight step over a queue repo in memory: `main` stands in for main@origin
 * (`refs/remotes/origin/main`), a child commit is the line, and the stamp is the file a green preflight writes.
 */

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-preflight-stamp-' })
  const { repo, commit, push, treeOf, programs } = yield* memoryHistory({ root, origin: false })
  const base = yield* commit({ files: { 'a.txt': 'a\n' }, message: 'a' })
  yield* push('main', base)
  const line = yield* commit({ parent: base, files: { 'b.txt': 'line\n' }, message: 'b' })
  const stamp = (input: { readonly tree: string; readonly base: string }, steps: ReadonlyArray<string> = ['precheck']) =>
    PreflightStamps.write({
      fs,
      path,
      root: repo,
      stamp: { ...input, plan: 'p', toolchain: 't', steps, at: '2026-12-13T00:00:00Z' },
    })
  const queue = path.join(repo, 'land-queue.txt')
  /** `check` answers for `LANDQ_PREFLIGHT_COMMAND`. */
  const intake = (env: Record<string, string>, check?: Answering) =>
    Effect.flatMap(answeredPrograms({ ...programs, ...(check === undefined ? {} : { check }) }), spawner =>
      preflightIntake({ fs, path, spawner, repo, queue, id: line, bookmark: 'l-line' }).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env: check === undefined ? env : { ...env, LANDQ_PREFLIGHT_COMMAND: 'check --quick' } }),
        ),
      ),
    )
  const shadowLog = fs.readFileString(path.join(repo, 'queue-ops.log')).pipe(Effect.orElseSucceed(() => ''))

  return { base, line, treeOf, stamp, commit, intake, shadowLog, moveMain: (id: string) => push('main', id) }
})

const enforce = { LANDQ_PREFLIGHT_STAMP: 'enforce' }

const run = <A, E>(body: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  body.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the enqueue preflight stamp', () => {
  it.live('refuses a stamp for another tree, and the hint names the one command to run', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* repository
        yield* repo.stamp({ tree: yield* repo.treeOf(repo.base), base: repo.base })
        const error = yield* Effect.flip(repo.intake(enforce))
        assert.include(error.message, 'no green preflight')
        assert.include(error.hint, 'node --run test:remote -- preflight')
      }),
    ),
  )

  it.live('passes a green stamp for the line merged onto main@origin', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* repository
        yield* repo.stamp({ tree: yield* repo.treeOf(repo.line), base: repo.base })
        yield* repo.intake(enforce)
      }),
    ),
  )

  it.live('calls a stamp stale once main moves, and names a line that no longer merges', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* repository
        yield* repo.stamp({ tree: yield* repo.treeOf(repo.line), base: repo.base })
        yield* repo.moveMain(yield* repo.commit({ parent: repo.base, files: { 'c.txt': 'other\n' }, message: 'other' }))
        const stale = yield* Effect.flip(repo.intake(enforce))
        assert.include(stale.message, 'stale preflight, rerun')
        yield* repo.moveMain(yield* repo.commit({ parent: repo.base, files: { 'b.txt': 'clash\n' }, message: 'clash' }))
        const conflicted = yield* Effect.flip(repo.intake(enforce))
        assert.include(conflicted.message, 'does not merge cleanly onto main@origin')
      }),
    ),
  )

  it.live('in shadow, the default, enqueues and logs the refusal beside the queue; 0 skips the check', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* repository
        yield* repo.intake({ LANDQ_PREFLIGHT_STAMP: '0' })
        assert.strictEqual(yield* repo.shadowLog, '')
        yield* repo.intake({})
        const log = yield* repo.shadowLog
        assert.include(log, `preflight-stamp ${repo.line} l-line would refuse: no green preflight`)
        assert.include(log, 'node --run test:remote -- preflight')
      }),
    ),
  )

  it.live('with a check command, refuses a red line with every red named and queues what could not be checked', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* repository
        const red: Answering = ({ args }) => Effect.succeed({ code: 1, stdout: `red: typecheck\nred: rules: a rule test > ${args.join(' ')}\n` })
        const error = yield* Effect.flip(repo.intake({}, red))
        assert.include(error.message, 'l-line was not queued, 2 red: typecheck; rules: a rule test > --quick l-line')
        assert.include(error.hint, 'preflight:quick')
        // Green passes without a stamp, even where a missing stamp refuses.
        yield* repo.intake(enforce, always({}))
        assert.strictEqual(yield* repo.shadowLog, '')
        // A green check's notices reach whoever enqueues, and the log.
        const notices = yield* repo.intake({}, always({ stdout: 'notice: the line deletes 1 file: a.txt\ngreen l-line\n' }))
        assert.deepStrictEqual(notices, ['the line deletes 1 file: a.txt'])
        assert.include(yield* repo.shadowLog, 'l-line notice: the line deletes 1 file: a.txt')
        // Exit 1 with nothing named, and a host that is down, say nothing about the line.
        yield* repo.intake({}, always({ code: 1 }))
        yield* repo.intake({}, always({ code: 255 }))
        assert.strictEqual((yield* repo.shadowLog).split('not checked: ').length - 1, 2)
      }),
    ),
  )

  it.live('asks the check command about a line with the small stamp, and not about one with the full stamp', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* repository
        const tree = yield* repo.treeOf(repo.line)
        const red = always({ code: 1, stdout: 'red: rules: one the small check does not run\n' })
        yield* repo.stamp({ tree, base: repo.base })
        assert.include((yield* Effect.flip(repo.intake(enforce, red))).message, 'l-line was not queued, 1 red: rules: one the small check')
        // A command that gives no answer leaves the small stamp, which is what enforce asks for.
        yield* repo.intake(enforce, always({ code: 255 }))
        assert.include(yield* repo.shadowLog, 'queued on its small check')
        yield* repo.stamp({ tree, base: repo.base }, ['unit', 'preflight'])
        yield* repo.intake(enforce, red)
      }),
    ),
  )
})
