import { Effect, Schema } from 'effect'
import type { CliBoot } from './boot.ts'

class CliBootNotRegistered extends Schema.TaggedError<CliBootNotRegistered>()('CliBootNotRegistered', {
  message: Schema.String,
  hint: Schema.String,
}) {}

let registered: CliBoot | undefined

/** The CLI boot a checkout registers once, before a test drives a command. */
export const registerCliBoot = (candidate: CliBoot): void => {
  registered = candidate
}

const noBoot = () =>
  new CliBootNotRegistered({
    message: 'no CLI boot is registered for this test run',
    hint: 'Import `@notrecode/cli-testing` from a checkout, whose `apps/cli/test/cli-boot.ts` registers one, or call `registerCliBoot` first.',
  })

/**
 * The module a checkout registers from, computed from this module's URL: `packages/cli-testing/src` is three directories
 * under the repository root, the same checkout shape `repositoryRootOf` reads. It is a path, never a dependency, so no
 * workspace cycle closes through it.
 */
const bootModule = new URL('../../../apps/cli/test/cli-boot.ts', import.meta.url).href

/**
 * The registered boot: a checkout's own module registers on first use, so a plugin test drives the real CLI without
 * importing `apps/cli`.
 */
export const cliBoot: Effect.Effect<CliBoot> = Effect.gen(function* () {
  if (registered !== undefined) return registered
  yield* Effect.tryPromise({
    try: () => import(/* @vite-ignore */ bootModule),
    catch: cause => new CliBootNotRegistered({ message: `no CLI boot is registered for this test run: ${String(cause)}`, hint: noBoot().hint }),
  }).pipe(Effect.orDie)
  if (registered === undefined) return yield* Effect.die(noBoot())

  return registered
})
