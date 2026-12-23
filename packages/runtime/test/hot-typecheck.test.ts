import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Path, Queue, Schedule } from 'effect'
import { startHotTypecheck, watchHotTypecheck } from '../src/hot-typecheck.ts'

/** One checker process records the package tokens it was asked to check. */
const recorder = (record: string) =>
  ["const fs = process.getBuiltinModule('fs')", `fs.appendFileSync(${JSON.stringify(record)}, \`\${process.argv.slice(2).join(' ')}\\n\`)`, ''].join('\n')

describe('hot type checks of saves outside a built-in plugin package', () => {
  it.live(
    'a save under a core package and under apps/web/src enqueues that package for the checker',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-hot-typecheck-' })
        const record = path.join(root, 'checked.txt')
        yield* fs.makeDirectory(path.join(root, 'tooling', 'typecheck'), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'tooling', 'typecheck', 'main.ts'), recorder(record))
        const coreSources = path.join(root, 'packages', 'runtime', 'src')
        const webSources = path.join(root, 'apps', 'web', 'src')
        for (const directory of [coreSources, webSources]) yield* fs.makeDirectory(directory, { recursive: true })
        const typecheck = yield* startHotTypecheck({ root, report: () => Effect.void, reportHealth: () => Effect.void })
        const armed = yield* Deferred.make<void>()
        let watchersReady = 0
        const onReady = () => {
          watchersReady += 1
          if (watchersReady === 2) Deferred.doneUnsafe(armed, Effect.void)
        }
        yield* watchHotTypecheck({ root, directory: coreSources, typecheck, onReady }).pipe(Effect.forkScoped)
        yield* watchHotTypecheck({ root, directory: webSources, typecheck, onReady }).pipe(Effect.forkScoped)
        yield* Deferred.await(armed)

        const readRecord = fs.readFileString(record).pipe(Effect.orElseSucceed(() => ''))
        const packages = [
          { name: 'packages/runtime', file: path.join(coreSources, 'saved.ts') },
          { name: 'apps/web', file: path.join(webSources, 'saved.ts') },
        ]
        // macOS answers `fs.watch` before FSEvents streams, so a save made right after `armed` may be seen by nobody (CW1 in
        // plans/17-verification-debt.md). The claim is that a save queues its package, not that the first one does: a
        // package nobody recorded yet is saved again, as a person would.
        let saves = 0
        const saveUnrecorded = Effect.gen(function* () {
          const text = yield* readRecord
          const missing = packages.filter(each => !text.includes(each.name))
          saves += 1
          yield* Effect.forEach(missing, each => fs.writeFileString(each.file, `export const save = ${saves}\n`), { discard: true })

          return missing.length === 0
        })
        yield* Effect.repeat(saveUnrecorded, { schedule: Schedule.spaced('1 second'), until: done => done }).pipe(Effect.timeoutOption('25 seconds'))
        const recorded = yield* readRecord
        assert.include(recorded, 'packages/runtime', `the core package was checked: ${recorded}`)
        assert.include(recorded, 'apps/web', `the web package was checked: ${recorded}`)
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  /** A checker process that names one type error in `packages/runtime` while `broken` exists, says each start, and waits for `go`. */
  const checker = (files: { readonly started: string; readonly go: string; readonly broken: string }) =>
    [
      "const fs = process.getBuiltinModule('fs')",
      `fs.appendFileSync(${JSON.stringify(files.started)}, \`\${process.argv.slice(2).join(' ')}\\n\`)`,
      `while (!fs.existsSync(${JSON.stringify(files.go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)`,
      `if (fs.existsSync(${JSON.stringify(files.broken)})) {`,
      "  console.log('packages/runtime/src/saved.ts(1,2): error TS2322: planted')",
      '  process.exitCode = 1',
      '}',
      '',
    ].join('\n')

  // Planted faults: keep the problems a server reported in its memory only (nothing is recovered, the first assertion times
  // out), or report the result of a check that ends after `pause` (the paused server's report is not empty).
  it.live(
    'a server that hands over reports nothing more, and the next one checks what it left and answers its open problem',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-hot-typecheck-handover-' })
        const files = { started: path.join(root, 'started.txt'), go: path.join(root, 'go'), broken: path.join(root, 'broken') }
        yield* fs.makeDirectory(path.join(root, 'tooling', 'typecheck'), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'tooling', 'typecheck', 'main.ts'), checker(files))
        yield* fs.writeFileString(files.broken, '')
        const runtime = { root: path.join(root, 'packages', 'runtime'), name: 'packages/runtime' }
        type Report = { readonly source: string; readonly problem: string; readonly status?: 'recovered' }
        const server = Effect.gen(function* () {
          const reports = yield* Queue.unbounded<Report>()
          const typecheck = yield* startHotTypecheck({
            root,
            report: () => Effect.void,
            reportHealth: ({ source, problem, status }) =>
              Effect.sync(() => void Queue.offerUnsafe(reports, status === undefined ? { source, problem } : { source, problem, status })),
          })

          return { typecheck, reports }
        })
        const starts = (count: number) =>
          Effect.repeat(
            fs.readFileString(files.started).pipe(
              Effect.map(text => text.split('\n').length - 1),
              Effect.orElseSucceed(() => 0),
            ),
            { schedule: Schedule.spaced('20 millis'), until: seen => seen >= count },
          )

        const first = yield* server
        yield* first.typecheck.queue([runtime])
        yield* starts(1)
        yield* first.typecheck.pause
        assert.deepStrictEqual(yield* first.typecheck.unfinished, [runtime], 'the check still running is left to the next server')
        yield* fs.writeFileString(files.go, '')

        const second = yield* server
        yield* second.typecheck.queue(yield* first.typecheck.unfinished)
        const failed = yield* Queue.take(second.reports)
        assert.strictEqual(failed.source, 'hot:types packages/runtime')
        assert.include(failed.problem, 'saved.ts:1:2 TS2322 planted')

        // A third server knows the problem from the health list only; the edit was fixed meanwhile.
        yield* fs.remove(files.broken)
        const third = yield* server
        yield* third.typecheck.inherit({ package: runtime, problem: failed.problem })
        assert.deepStrictEqual(yield* Queue.take(third.reports), { source: failed.source, problem: failed.problem, status: 'recovered' })

        assert.strictEqual(yield* Queue.size(first.reports), 0, 'the paused server said nothing')
        // The next server did not take over: the first one checks what it still has.
        yield* fs.writeFileString(files.broken, '')
        yield* first.typecheck.resume
        assert.strictEqual((yield* Queue.take(first.reports)).problem, failed.problem)
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
