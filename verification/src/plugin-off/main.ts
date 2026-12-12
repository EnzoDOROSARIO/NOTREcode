import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Stdio } from 'effect'
import { renderReport, rowBroken } from './matrix.ts'
import { buildBundle, runMatrix } from './run.ts'

/**
 * The matrix by hand: `node verification/src/plugin-off/main.ts [--bundle <notre.mjs>] [--rows baseline,off:threads]
 * [--concurrency 2] [--json <file>]`. Without `--bundle` it builds one first. Prints one line per finished row, then the
 * report; `--json` also keeps every row's outcomes for a plan to quote.
 */
const flagIn = (args: ReadonlyArray<string>) => (name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

const program = Effect.scoped(
  Effect.gen(function* () {
    const flag = flagIn(yield* (yield* Stdio.Stdio).args)
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-plugin-off-' })
    const given = flag('--bundle')
    const binaries = given === undefined ? yield* buildBundle({ repoRoot, directory: scratch }) : { bundle: path.resolve(given) }
    const rows = flag('--rows')
    const results = yield* runMatrix({
      binaries,
      root: path.join(scratch, 'rows'),
      only: rows?.split(','),
      concurrency: Number(flag('--concurrency') ?? '2'),
      onRow: result =>
        Console.log(`${rowBroken(result).length === 0 ? '✓' : '✗'} ${result.row.id} (${result.closure.length} off) ${rowBroken(result).join(' ')}`),
    })
    const json = flag('--json')
    if (json !== undefined) yield* fs.writeFileString(json, `${JSON.stringify(results, null, 2)}\n`)
    yield* Console.log(renderReport(results))
  }),
)

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
