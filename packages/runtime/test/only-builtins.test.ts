import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Cause, Effect, Exit, Layer, Schema } from 'effect'
import { builtin, local, runtimeInfo } from '../src/index.ts'
import { onlyBuiltins } from '../src/testing.ts'
import { environment, platform, scratch } from './harness.ts'

const greet = defineOperation({ id: 'fixture.greet', kind: 'query', input: Schema.Struct({}), output: Schema.String, error: Schema.Never })

const fixture = (
  id: string,
  options: { readonly on?: boolean; readonly requires?: ReadonlyArray<string>; readonly operations?: ReadonlyArray<typeof greet> } = {},
) =>
  builtin({
    id,
    description: `fixture: ${id}`,
    enabledByDefault: options.on ?? true,
    manifest: { requires: { plugins: [...(options.requires ?? [])] } },
    config: Schema.Struct({}),
    plugins: () => [definePlugin({ id, version: '1.0.0', operations: options.operations ?? [], setup: Effect.succeed([]) })],
  })

const distribution = [
  fixture('a', { requires: ['b'] }),
  fixture('b', { requires: ['c'] }),
  fixture('c', { on: false }),
  fixture('greeter', { operations: [greet] }),
  fixture('opt-in', { on: false }),
]

const boot = <A, E>(ids: ReadonlyArray<string>, use: Effect.Effect<A, E, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const booted = onlyBuiltins(ids)
    const runtime = local({ project: dirs.project, pluginLoad: 'off', builtins: () => booted.entries(distribution) })

    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home })))), booted.named)
  }).pipe(Effect.scoped, Effect.provide(platform))

const loaded = Effect.flatMap(Kernel, kernel => Effect.map(kernel.invoke(runtimeInfo, {}), info => info.plugins.builtin))

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => (Exit.isFailure(exit) ? Cause.pretty(exit.cause) : 'it succeeded')

describe('onlyBuiltins', () => {
  it.live('boots the named built-ins, an opt-in one included, and what they require', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual([...(yield* boot(['a', 'opt-in'], loaded))].toSorted(), ['a', 'b', 'c', 'opt-in'])
    }),
  )

  it.live('names the left-out built-in that defines an operation a case calls', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        boot(
          ['a'],
          Effect.flatMap(Kernel, kernel => kernel.invokeEncoded('fixture.greet', {})),
        ),
      )
      assert.include(failureOf(exit), 'fixture.greet needs the built-in "greeter"')
    }),
  )

  it.live('keeps any other failure as it was, and refuses an id nothing ships', () =>
    Effect.gen(function* () {
      assert.include(failureOf(yield* Effect.exit(boot(['a'], Effect.fail(new Error('the case is wrong'))))), 'the case is wrong')
      const unowned = yield* Effect.exit(
        boot(
          ['a'],
          Effect.flatMap(Kernel, kernel => kernel.invokeEncoded('fixture.nobody', {})),
        ),
      )
      assert.include(failureOf(unowned), 'fixture.nobody is not registered in this generation')
      assert.throws(() => onlyBuiltins(['typo']).entries(distribution), 'no built-in is called "typo"')
    }),
  )
})
