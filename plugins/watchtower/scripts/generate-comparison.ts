/**
 * Regenerates COMPARISON.md at the repository root from the local reference checkouts and CLIs, offline (no clone, no
 * fetch, no model). Until the runtime registers watchtower, notrecode's registry comes from `notre ops --json`, mirrored as
 * contract-only operations so the `ours` column reads the same ids a live kernel would.
 *
 *   node plugins/watchtower/scripts/generate-comparison.ts [--online]
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { watchtowerOperations, watchtowerReport, watchtowerScan } from '../src/contracts.ts'
import { watchtowerPlugin } from '../src/index.ts'

const OperationList = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(['query', 'mutation', 'stream', 'subscription']),
      description: Schema.optionalKey(Schema.String),
    }),
  ),
)

const registrySnapshot = (repo: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const path = yield* Path.Path
      const handle = yield* spawner.spawn(ChildProcess.make('node', [path.join(repo, 'apps/cli/src/main.ts'), 'ops', '--json'], { cwd: repo, stdin: 'ignore' }))
      const output = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      return yield* Schema.decodeUnknownEffect(OperationList)(output).pipe(
        Effect.mapError(
          () =>
            new Error(
              `\`notre ops --json\` printed no operation list (${output.trim().split('\n')[0]?.slice(0, 160) || 'empty output'}); run \`node apps/cli/src/main.ts ops --json\`, fix the CLI, then rerun this script`,
            ),
        ),
      )
    }),
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repo = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
  // The CLI registers watchtower itself; mirroring its operations next to the real plugin would define them twice.
  const own = new Set(watchtowerOperations.map(operation => operation.id))
  const operations = (yield* registrySnapshot(repo)).filter(operation => !own.has(operation.id))
  const registry = definePlugin({
    id: 'notrecode-registry-snapshot',
    version: '1.0.0',
    operations: operations.map(operation =>
      defineOperation({
        id: operation.id,
        kind: operation.kind,
        description: operation.description ?? operation.id,
        input: Schema.Unknown,
        output: Schema.Unknown,
      }),
    ),
    setup: Effect.succeed([]),
  })
  const home = yield* fs.makeTempDirectoryScoped()
  const online = (yield* (yield* Stdio.Stdio).args).includes('--online')
  yield* Effect.gen(function* () {
    const kernel = yield* makeKernel([watchtowerPlugin({ home, oursRoot: repo }), registry])
    const scan = yield* kernel.invoke(watchtowerScan, { offline: !online })
    yield* Effect.forEach(
      scan.sources,
      source => Effect.log(`${source.sourceId}: head ${source.head?.slice(0, 10) ?? '—'}, ${source.signalCount} signals`, ...source.warnings),
      { discard: true },
    )
    const report = yield* kernel.invoke(watchtowerReport, { writeTo: path.join(repo, 'COMPARISON.md') })
    yield* Effect.log(`wrote ${report.written} (${operations.length} notrecode operations)`)
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(home, 'watchtower.db') })))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

NodeRuntime.runMain(program)
