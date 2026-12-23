import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { AdapterReport, adapterFailures, sqlStorageConformance } from '../src/adapters/index.ts'

type CaseOutcome = AdapterReport['cases'][number]['outcomes'][number]

/** The Bun run: `bun <this file>` prints the `AdapterReport` the Bun driver produced in its own runtime. */
const fixture = new URL('./fixtures/sql-drivers.mjs', import.meta.url)

/**
 * A database file of its own per case, on the Node driver: the reference every Bun observation is compared with. The
 * case's scope closes the client, so the next case starts on a database nothing has written to.
 */
const freshNodeDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const client = SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'conformance-node-' }), 'db.sqlite') })
  return yield* Effect.map(Layer.build(client), context => Context.get(context, SqlClient.SqlClient))
})

/** What a driver observed, or how it failed, in the words `adapterFailures` uses: a finding reads the same either way. */
const said = (driver: string, outcome: CaseOutcome | undefined) =>
  outcome === undefined
    ? `${driver} reported no outcome`
    : outcome.ok
      ? `${driver} observed ${JSON.stringify(outcome.observation)}`
      : `${driver} failed: ${outcome.error ?? ''}`

/**
 * plans/17 CF1: the storage contract's cases (`sqlStorageCases`, run through `sqlStorageConformance`) are the same on
 * every SQLite driver, but `bun:sqlite` only exists inside Bun: a driver that differs there would refuse SQL every
 * plugin writes, and nothing on Node would notice. The Node driver is the reference; the Bun run happens in a Bun child
 * and its report is compared case for case.
 *
 * The Durable Object driver's half of CF1 is proven in workerd by `deploy/test/storage-do.system.test.ts`, against the
 * same cases and the same Node reference.
 */
describe('SQL storage: the Bun driver, in Bun, against the Node driver', () => {
  it.live('observes what the Node SQLite driver observes, case for case', context =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const path = yield* Path.Path
        const bun = yield* spawner.string(ChildProcess.make('bun', ['--version'])).pipe(
          Effect.map(text => text.trim()),
          Effect.option,
        )
        if (Option.isNone(bun)) return context.skip('environment: bun is not on PATH (install Bun 1.4+, or `nix run nixpkgs#bun -- …`)')

        const reference = yield* sqlStorageConformance({ implementations: [{ name: 'node', make: freshNodeDatabase }] })
        assert.deepStrictEqual(adapterFailures(reference), [], 'the Node driver broke the storage contract itself')

        const entry = yield* path.fromFileUrl(fixture)
        const ran = yield* Effect.scoped(
          Effect.gen(function* () {
            const child = yield* spawner.spawn(ChildProcess.make('bun', [entry], { stdin: 'ignore', killSignal: 'SIGKILL' }))
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
              { concurrency: 'unbounded' },
            )

            return { stdout, stderr, exitCode: Number(exitCode) }
          }),
        )
        assert.strictEqual(
          ran.exitCode,
          0,
          `bun ${bun.value} did not run the Bun driver (exit ${ran.exitCode}): ${ran.stderr === '' ? ran.stdout : ran.stderr}`,
        )

        const report = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AdapterReport))(ran.stdout.trim())
        assert.deepStrictEqual(report.implementations, ['bun'], 'the Bun run reports the driver it ran')
        assert.strictEqual(report.cases.length, reference.cases.length, 'the Bun run reports every case the Node one did')

        for (const referenceCase of reference.cases) {
          const observed = report.cases.find(each => each.case === referenceCase.case)?.outcomes[0]
          const expected = referenceCase.outcomes[0]
          assert.deepStrictEqual(
            { ok: observed?.ok, observation: observed?.observation },
            { ok: expected?.ok, observation: expected?.observation },
            `sql storage / ${referenceCase.case}: ${said('bun', observed)}; ${said('node', expected)}`,
          )
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
