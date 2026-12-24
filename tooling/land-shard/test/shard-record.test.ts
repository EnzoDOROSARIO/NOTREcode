import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Record, Schema } from 'effect'
import { mergeRecordCaches } from '../shard-record.ts'

const Merged = Schema.Struct({
  projects: Schema.Struct({
    unit: Schema.Struct({
      modules: Schema.Array(Schema.String),
      files: Schema.Record(Schema.String, Schema.Struct({ deps: Schema.Array(Schema.Number) })),
    }),
  }),
})
const decodeMerged = Schema.decodeUnknownSync(Schema.fromJsonString(Merged))

/** The durations a record run leaves: this run's times for the test map, and each host's own for the next split. */
const results = (files: globalThis.Record<string, number>) =>
  JSON.stringify({ version: 1, projects: { unit: { files: Record.map(files, duration => ({ duration })) } } })

describe('shard record merge', () => {
  it.effect('a host keeps its own times, and its old time never replaces the one another host just measured', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const out = yield* fs.makeTempDirectoryScoped()
      const shard = Effect.fnUntraced(function* (input: { readonly host: string; readonly speed: number; readonly share: string; readonly text: string }) {
        const directory = path.join(out, `${input.host}.cache`)
        yield* fs.makeDirectory(directory)
        yield* fs.writeFileString(path.join(directory, 'host'), `${input.host}\n`)
        yield* fs.writeFileString(path.join(directory, 'speed'), `${String(input.speed)}\n`)
        yield* fs.writeFileString(path.join(directory, 'files'), input.share)
        yield* fs.writeFileString(path.join(directory, 'results.json'), input.text)

        return directory
      })
      // a moved from m1 to box: m1's Vitest still has the time of an earlier run there. gone ran nowhere any more.
      const directories = [
        yield* shard({ host: 'box', speed: 1, share: 'a.test.ts\n', text: results({ 'a.test.ts': 2000 }) }),
        yield* shard({ host: 'm1', speed: 2, share: 'b.test.ts\n', text: results({ 'a.test.ts': 9000, 'b.test.ts': 500 }) }),
      ]
      const previous = path.join(out, 'previous.json')
      yield* fs.writeFileString(
        previous,
        JSON.stringify({ version: 1, projects: { box: { files: { 'b.test.ts': { duration: 1100 }, 'gone.test.ts': { duration: 5 } } } } }),
      )
      yield* mergeRecordCaches({ out, directories, previous, reference: 'box' })
      const read = (name: string) => fs.readFileString(path.join(out, name)).pipe(Effect.map(text => JSON.parse(text)))

      assert.deepStrictEqual((yield* read('results.json')).projects.unit.files, { 'a.test.ts': { duration: 2000 }, 'b.test.ts': { duration: 1000 } })
      assert.deepStrictEqual((yield* read('host-durations.json')).projects, {
        box: { files: { 'b.test.ts': { duration: 1100 }, 'a.test.ts': { duration: 2000 } } },
        m1: { files: { 'a.test.ts': { duration: 9000 }, 'b.test.ts': { duration: 500 } } },
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // 2026-12-23: the table gave emi the reference's speed where it was 2.4 times faster, and the record lost half its seconds.
  it.effect('a file costs the same whichever host ran it: the speed is measured on its share of the run, not read from the table', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const out = yield* fs.makeTempDirectoryScoped()
      const common = (ms: number) => Object.fromEntries(Array.from({ length: 20 }, (_, at) => [`${String(at)}.test.ts`, ms]))
      const shard = Effect.fnUntraced(function* (host: string, table: string, files: globalThis.Record<string, number>) {
        const directory = path.join(out, `${host}.cache`)
        yield* fs.makeDirectory(directory)
        yield* fs.writeFileString(path.join(directory, 'host'), `${host}\n`)
        yield* fs.writeFileString(path.join(directory, 'speed'), `${table}\n`)
        yield* fs.writeFileString(path.join(directory, 'results.json'), results(files))

        return directory
      })
      const previous = path.join(out, 'previous.json')
      const files = (durations: globalThis.Record<string, number>) => ({ files: Record.map(durations, duration => ({ duration })) })
      yield* fs.writeFileString(
        previous,
        JSON.stringify({
          version: 1,
          projects: { slow: files({ ...common(3000), 'busy.test.ts': 100, 'moved.test.ts': 2900 }), fast: files({ ...common(1000), 'busy.test.ts': 400 }) },
        }),
      )
      const directories = [
        yield* shard('fast', '1', { ...common(1000), 'busy.test.ts': 4000 }),
        // under 20 files in common with the reference: the table is all there is
        yield* shard('new', '2', { 'moved.test.ts': 1500 }),
      ]
      const speeds = yield* mergeRecordCaches({ out, directories, previous, reference: 'slow' })
      const recorded = JSON.parse(yield* fs.readFileString(path.join(out, 'results.json')))

      assert.deepStrictEqual(speeds, { fast: 3, new: 2 })
      assert.deepStrictEqual(recorded.projects.unit.files, {
        ...files(common(3000)).files,
        'moved.test.ts': { duration: 3000 },
        // ten times slower on a busy host: held to 1.25 times what that host took before
        'busy.test.ts': { duration: 1500 },
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // 2026-12-24: every CLI test was a loader of every command, so an edit of one command ran them all.
  it.effect('a file is a loader of the modules it ran, not of the ones behind a lazy import it never reached', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const out = yield* fs.makeTempDirectoryScoped()
      const directory = path.join(out, 'box.cache')
      yield* fs.makeDirectory(path.join(directory, 'reads'), { recursive: true })
      const modules = ['src/cli.ts', 'src/serve.ts', 'src/table.json', 'node_modules/effect/index.js']
      const names = ['ran.test.ts', 'failed.test.ts', 'spawned.test.ts', 'untraced.test.ts']
      const files = Object.fromEntries(names.map(name => [name, { deps: [0, 1, 2, 3] }]))
      yield* fs.writeFileString(path.join(directory, 'dependencies.json'), JSON.stringify({ projects: { unit: { modules, files } } }))
      yield* fs.writeFileString(
        path.join(directory, 'results.json'),
        JSON.stringify({ projects: { unit: { files: Object.fromEntries(names.map(name => [name, { duration: 5, failed: name === 'failed.test.ts' }])) } } }),
      )
      const trace = (file: string, ran?: ReadonlyArray<string>) =>
        fs.writeFileString(path.join(directory, 'reads', `${file}.json`), JSON.stringify({ file, ran }))
      yield* trace('ran.test.ts', ['src/cli.ts'])
      yield* trace('failed.test.ts', ['src/cli.ts'])
      yield* trace('spawned.test.ts')
      yield* mergeRecordCaches({ out, directories: [directory], previous: path.join(out, 'none.json'), reference: undefined })
      const { unit } = decodeMerged(yield* fs.readFileString(path.join(out, 'dependencies.json'))).projects
      const loaded = Record.map(unit.files, row => row.deps.map(at => unit.modules[at]))

      assert.deepStrictEqual(loaded, {
        'ran.test.ts': ['src/cli.ts', 'src/table.json', 'node_modules/effect/index.js'],
        'failed.test.ts': modules,
        'spawned.test.ts': modules,
        'untraced.test.ts': modules,
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Vitest keeps the row of a file another host took over: main's record then named what an older commit's test loaded.
  it.effect("a file's modules are the ones this run saw, never an old row a host kept", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const out = yield* fs.makeTempDirectoryScoped()
      const shard = Effect.fnUntraced(function* (host: string, share: string, rows: globalThis.Record<string, string>) {
        const directory = path.join(out, `${host}.cache`)
        yield* fs.makeDirectory(directory)
        yield* fs.writeFileString(path.join(directory, 'files'), `${share}\n`)
        const modules = Object.values(rows)
        const files = Object.fromEntries(Object.keys(rows).map((file, at) => [file, { deps: [at] }]))
        yield* fs.writeFileString(path.join(directory, 'dependencies.json'), JSON.stringify({ projects: { unit: { modules, files } } }))

        return directory
      })
      const directories = [
        yield* shard('box', 'a.test.ts', { 'a.test.ts': 'src/now.ts' }),
        yield* shard('m1', 'b.test.ts', { 'a.test.ts': 'src/before.ts', 'b.test.ts': 'src/b.ts' }),
      ]
      yield* mergeRecordCaches({ out, directories, previous: path.join(out, 'none.json'), reference: undefined })
      const { unit } = decodeMerged(yield* fs.readFileString(path.join(out, 'dependencies.json'))).projects

      assert.deepStrictEqual(
        Record.map(unit.files, row => row.deps.map(at => unit.modules[at])),
        { 'a.test.ts': ['src/now.ts'], 'b.test.ts': ['src/b.ts'] },
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // 2026-12-24: 451 unit files ran for the web entry because a server module they loaded names it for Vite.
  it.effect('a trace is complete when the file passed and nothing read past it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const out = yield* fs.makeTempDirectoryScoped()
      const directory = path.join(out, 'box.cache')
      yield* fs.makeDirectory(path.join(directory, 'reads'), { recursive: true })
      const flags = {
        'quiet.test.ts': { spawned: false, addons: false },
        'failed.test.ts': { spawned: false, addons: false },
        'spawned.test.ts': { spawned: true, addons: false },
        'bundled.test.ts': { spawned: false, addons: true },
        'silent.test.ts': {},
      }
      const files = Record.map(flags, (_, file) => ({ duration: 5, failed: file === 'failed.test.ts' }))
      yield* fs.writeFileString(path.join(directory, 'results.json'), JSON.stringify({ projects: { unit: { files } } }))
      for (const [file, flag] of Object.entries(flags))
        yield* fs.writeFileString(path.join(directory, 'reads', `${file}.json`), JSON.stringify({ file, ...flag }))
      yield* mergeRecordCaches({ out, directories: [directory], previous: path.join(out, 'none.json'), reference: undefined })
      const merged: { readonly files: globalThis.Record<string, { readonly complete: boolean }> } = JSON.parse(
        yield* fs.readFileString(path.join(out, 'reads.json')),
      )

      assert.deepStrictEqual(
        Object.keys(merged.files).filter(file => merged.files[file]?.complete === true),
        ['quiet.test.ts'],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
