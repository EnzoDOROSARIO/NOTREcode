#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { TestBoot } from '@notrecode/runtime/test-boot'
import { Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Row, waiting } from './rows.ts'

/**
 * `node --run test:boot -- <package folder or test file>...`: writes which operations each test file reaches to its
 * package's `test/boot.gen.json`, which is what its boots then compose (`packages/runtime/src/test-boot.ts`).
 *
 * The first round boots the package under test alone, so most of it fails. Each round adds the operations the last one
 * reached, until a round reaches nothing new. A round is an ordinary Vitest run of the files the last one changed.
 */

class RecordFailed extends Schema.TaggedError<RecordFailed>()('RecordFailed', { message: Schema.String, hint: Schema.String }) {}

/** A chain of plugins that each reach the next one ends well before this: the packages measured took three. */
const maxRounds = 8

const Report = Schema.fromJsonString(
  Schema.Struct({ testResults: Schema.Array(Schema.Struct({ name: Schema.String, status: Schema.String, message: Schema.String })) }),
)
const WholeSet = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
const Recorded = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(Schema.String)))

/** One line per test file, so two changes that each record a file merge. */
const render = (rows: ReadonlyMap<string, ReadonlyArray<string>>) =>
  `{\n${[...rows]
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([file, operations]) => `  ${JSON.stringify(file)}: ${JSON.stringify(operations)}`)
    .join(',\n')}\n}\n`

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const args = yield* (yield* Stdio.Stdio).args
  const root = path.resolve(import.meta.dirname, '../..')
  if (args.length === 0)
    return yield* new RecordFailed({ message: 'test:boot needs a package folder or a test file', hint: 'For example: node --run test:boot -- plugins/goals' })
  yield* fs.makeDirectory(path.join(root, '.tmp/test-boot'), { recursive: true })
  const work = yield* fs.makeTempDirectory({ directory: path.join(root, '.tmp/test-boot'), prefix: 'record-' })
  const rowsIn = path.join(work, 'rows')
  yield* fs.makeDirectory(rowsIn, { recursive: true })

  const readRows = Effect.gen(function* () {
    const names = (yield* fs.readDirectory(rowsIn)).filter(name => name.endsWith('.json'))
    const rows = yield* Effect.forEach(names, name => Effect.flatMap(fs.readFileString(path.join(rowsIn, name)), Schema.decodeUnknownEffect(Row)))

    return new Map(rows.map(row => [row.file, row.operations] as const))
  })

  let known: ReadonlyMap<string, ReadonlyArray<string>> = new Map()
  /** Each file's latest result: a round runs only some of them, and one that fails twice without learning is not run again. */
  const failed = new Map<string, boolean>()
  const retried = new Set<string>()
  let targets: ReadonlyArray<string> = args
  let settled = false
  for (let round = 1; round <= maxRounds && !settled; round += 1) {
    const report = path.join(work, `round-${round}.json`)
    yield* spawner.exitCode(
      ChildProcess.make(path.join(root, 'node_modules/.bin/vitest'), ['run', '--project', 'unit', '--reporter=json', `--outputFile=${report}`, ...targets], {
        cwd: root,
        env: { NOTRECODE_TEST_BOOT: `record:${rowsIn}` },
        extendEnv: true,
        stdout: 'ignore',
        stderr: 'ignore',
      }),
    )
    const results = (yield* Schema.decodeUnknownEffect(Report)(yield* fs.readFileString(report))).testResults
    for (const result of results) failed.set(result.name, result.status !== 'passed')
    const rows = yield* readRows
    const learned = [...rows].filter(([file, operations]) => operations.length > (known.get(file)?.length ?? 0)).map(([file]) => file)
    yield* Console.log(
      `round ${round}: ${results.length} files, ${results.filter(result => failed.get(result.name)).length} red, ${learned.length} learned something`,
    )
    // A red file that learned nothing gets one more run: a time limit on a busy machine also ends that way.
    const again = [...failed].filter(([file, isRed]) => isRed && !learned.includes(file) && !retried.has(file)).map(([file]) => file)
    for (const file of again) retried.add(file)
    const next = [...learned, ...again]
    settled = next.length === 0
    targets = next.map(file => path.relative(root, file))
    known = rows
  }

  const byPackage = new Map<string, Map<string, ReadonlyArray<string>>>()
  for (const [file, operations] of yield* readRows) {
    const directory = TestBoot.packageOf(path.relative(root, file))
    if (directory === undefined) continue
    const rows = byPackage.get(directory) ?? new Map<string, ReadonlyArray<string>>()
    byPackage.set(directory, rows.set(path.relative(path.join(root, directory), file), operations))
  }
  yield* Effect.forEach(byPackage, ([directory, rows]) =>
    Effect.gen(function* () {
      const file = path.join(root, directory, TestBoot.recordFile)
      const before = Option.getOrElse(
        yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Recorded)), Effect.option),
        (): Readonly<Record<string, ReadonlyArray<string>>> => ({}),
      )
      const kept = yield* Effect.filter(Object.entries(before), ([test]) => fs.exists(path.join(root, directory, test)))
      const merged = new Map([...kept, ...rows])
      yield* fs.writeFileString(file, render(merged))
      yield* Console.log(`${directory}/${TestBoot.recordFile}: ${merged.size} files`)
    }),
  )
  // A package that ran and has no row boots nothing this way, so it waits for nothing either.
  const ran = new Set([...failed.keys()].map(file => TestBoot.packageOf(path.relative(root, file))))
  const listFile = path.join(root, 'tooling/test-boot/whole-set.json')
  const listed = Object.entries(yield* Effect.flatMap(fs.readFileString(listFile), Schema.decodeUnknownEffect(WholeSet)))
  const stay = listed.filter(([name, reason]) => reason !== waiting || !ran.has(name))
  if (stay.length < listed.length) {
    yield* fs.writeFileString(listFile, `${JSON.stringify(Object.fromEntries(stay), null, 2)}\n`)
    const left = stay.filter(([, reason]) => reason === waiting).length
    yield* Console.log(`whole-set.json: ${left} packages still wait: set notRecordedYet to ${left} in tooling/test-boot/test/whole-set.test.ts`)
  }
  const red = [...failed].filter(([, isRed]) => isRed).map(([file]) => file)
  if (red.length > 0)
    return yield* new RecordFailed({
      message: `${red.length} files still fail:\n${red.map(each => `  ${path.relative(root, each)}`).join('\n')}`,
      hint: `Run one with NOTRECODE_TEST_BOOT=full: if it passes there, it depends on a plugin it never calls. The reports are in ${path.relative(root, work)}.`,
    })
  if (!settled) return yield* new RecordFailed({ message: `still changing after ${maxRounds} rounds`, hint: 'Run the same command again.' })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
