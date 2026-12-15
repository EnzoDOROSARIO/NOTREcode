import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { presetsList } from '../src/contracts.ts'
import { managerBuiltins, scratch, session } from './harness.ts'

/**
 * A preset of a person's own is applied by its name, and a built-in of that name is what `presets.preview` and
 * `presets.apply` resolve: the declared one would be listed and never applied. `declaredPresets` refuses it instead,
 * naming the file to rename.
 */
const FailureShape = Schema.Struct({ message: Schema.String, hint: Schema.String })

/** The typed failure of an exit, decoded so a test reads real fields instead of casting `unknown`. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return undefined
  const reason = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (reason?._tag !== 'Fail') return undefined
  return Schema.decodeUnknownSync(FailureShape)(reason.error)
}

describe('a user preset named like a built-in', () => {
  it.live(
    'is refused, naming its file and the rename, instead of being listed and never applied',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(dirs.home, 'presets.json')
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          file,
          `${JSON.stringify({ presets: [{ id: 'daily', sentence: 'My own daily, which nothing would apply.', plugins: { 'web-tools': false } }] }, null, 2)}\n`,
        )
        yield* session({
          home: dirs.home,
          profile: { builtins: () => managerBuiltins },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const exit = yield* Effect.exit(kernel.invoke(presetsList, {}))
            const failure = failureOf(exit)
            assert.isDefined(failure, 'the catalog refuses the shadowing preset rather than listing two `daily` rows')
            assert.include(failure?.message ?? '', 'presets.json', 'the refusal names the file that declares it')
            assert.include(failure?.message ?? '', 'daily')
            assert.include(failure?.hint ?? '', 'rename it, then run notre presets catalog')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    // One runtime boot.
    15_000,
  )
})
