import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Effect, Schema } from 'effect'
import { capabilities } from '../src/capabilities.ts'
import { cliCatalog } from '../src/profile.ts'

const Answer = Schema.fromJsonString(
  Schema.Struct({ plugins: Schema.Array(Schema.Struct({ settings: Schema.Array(Schema.Struct({ key: Schema.String, default: Schema.Json })) })) }),
)

describe('notre config schema', () => {
  // Boots `notre` and the whole built-in list: 5 to 7 s on a loaded machine.
  it.live(
    'gives every plugin switch the default of the full profile, not of the few plugins the command itself boots',
    () =>
      Effect.gen(function* () {
        const { home, project } = yield* scratch
        const result = yield* runCliIn({ home, project, args: ['config', 'schema', '--json'] })
        assert.isTrue(result.success, result.output)
        const { plugins } = yield* Schema.decodeUnknownEffect(Answer)(result.stdout)
        const listed = new Map(plugins.flatMap(plugin => plugin.settings).map(setting => [setting.key, setting.default] as const))
        const full = yield* cliCatalog({ enabled: new Set(capabilities), scripted: undefined, autoWorkspace: false })
        assert.isNotEmpty(full)
        assert.deepStrictEqual(
          full.map(entry => [entry.id, listed.get(`${entry.id}.enabled`)]),
          full.map(entry => [entry.id, entry.enabledByDefault]),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
