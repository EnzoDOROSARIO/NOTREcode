import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Console, DateTime, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { PreflightStamps } from './landing-preflight.ts'

/**
 * `node plugins/integration-queue/src/landing-preflight-main.ts write --root R --tree T --base B --plan H --toolchain
 * C --steps a,b`, run by `node --run test:remote -- preflight` once every step was green: it writes the stamp
 * the enqueue reads, so the stamp's shape has one owner. Prints the file it wrote.
 */

class StampUsage extends Schema.TaggedError<StampUsage>()('StampUsage', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 64
}

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const root = flag(args, 'root')
  if (args[0] !== 'write' || root === undefined)
    return yield* new StampUsage({
      message: 'usage: landing-preflight-main.ts write --root R --tree T --base B --plan H --toolchain C --steps a,b',
      hint: 'Run `node --run test:remote -- preflight`: it writes the stamp itself when every step is green.',
    })
  const stamp = yield* Schema.decodeUnknownEffect(PreflightStamps.schema)({
    tree: flag(args, 'tree'),
    base: flag(args, 'base'),
    plan: flag(args, 'plan'),
    toolchain: flag(args, 'toolchain'),
    steps: Array.filter((flag(args, 'steps') ?? '').split(','), step => step !== ''),
    at: DateTime.formatIso(yield* DateTime.now),
  })
  const file = yield* PreflightStamps.write({ fs: yield* FileSystem.FileSystem, path: yield* Path.Path, root, stamp })
  yield* Console.log(file)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
