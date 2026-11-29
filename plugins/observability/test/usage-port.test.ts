import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { usageRecord } from '../src/index.ts'

/**
 * The usage contract's home (plans/work/adapters.md §5 D). `usage.record` is how every producer reports what a model
 * call consumed, and a hosted profile has no observability plugin: a profile that supplies a recorder contribution must
 * be able to record usage, which means the contract cannot live in the plugin whose default recorder it also is.
 *
 * Two claims, both about edges rather than plugin behavior: the contract is importable from `@maocode/runtime-contracts`
 * as the very object observability re-exports (no second operation id, no second Schema), and the producers name that
 * path instead of reaching the observability package.
 */

/** Every module specifier a TypeScript source declares, as written. */
const specifiersOf = (text: string): ReadonlyArray<string> => [...text.matchAll(/(?:from|import)\s+'([^']+)'/gu)].map(match => match[1] ?? '')

const producers = ['plugins/models/src/models-plugin.ts', 'plugins/agent-runtimes/src/turn.ts'] as const

/**
 * The usage contract, as a hosted profile imports it: no observability plugin in the graph. The specifier is a value so
 * the assertion, not the bundler, reports a contract that has no home outside the observability plugin.
 */
const contractPath = '@maocode/runtime-contracts/usage'

const sharedContract = Effect.tryPromise({
  try: () => import(contractPath),
  catch: error => error,
}).pipe(Effect.option)

const repositoryOf = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', '..', '..'))

describe('the usage contract’s home', () => {
  it.effect('@maocode/runtime-contracts/usage exports the one usage.record operation observability re-exports', () =>
    Effect.gen(function* () {
      const shared = yield* sharedContract
      assert.isTrue(Option.isSome(shared), 'the usage contract lives only in the observability plugin, so a profile without it cannot record usage')
      const contract = Option.getOrThrow(shared)
      assert.strictEqual(contract.usageRecord.id, 'usage.record')
      assert.strictEqual(contract.usageRecord.kind, 'mutation')
      // One object, not a parallel definition: a producer's invocation and a recorder's contribution must meet.
      assert.strictEqual(contract.usageRecord, usageRecord)
    }),
  )

  it.effect('the model plugin and the agent runtime reach usage through the contract, not observability', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* repositoryOf
      for (const producer of producers) {
        const specifiers = specifiersOf(yield* fs.readFileString(path.join(repository, producer)))
        assert.include(specifiers, '@maocode/runtime-contracts/usage', `${producer} records usage through the contract`)
        for (const rejected of ['@maocode/observability', '@maocode/observability/contracts'])
          assert.notInclude(specifiers, rejected, `${producer} must not reach the usage contract through ${rejected}`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
