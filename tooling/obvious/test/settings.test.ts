import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { capabilities } from '../../../apps/cli/src/capabilities.ts'
import { cliBuiltins } from '../../../apps/cli/src/profile.ts'
import { SettingsCatalog } from '../../../plugins/config/src/registry.ts'

/** What `notre config search`, `notre config schema` and the web Settings page read: the CLI's own built-in set. */
const settings = (project: string) =>
  SettingsCatalog.make({
    builtins: cliBuiltins({
      project,
      enabled: new Set(capabilities),
      platform: NodeServices.layer,
      scriptedTurns: undefined,
      autoWorkspace: false,
    }),
  }).settings

describe('a setting is a sentence, not its own name', () => {
  // reason: builds the whole built-in registry, which imports every plugin's option Schema
  it.effect(
    'every plugin option carries a description instead of the `<plugin> <field>.` placeholder',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const registry = settings(path.resolve(import.meta.dirname, '../../..'))
        assert.isAtLeast(registry.length, 300)
        const placeholder = registry
          .filter(setting => {
            const field = setting.info.key.split('.').slice(1).join('.')
            return setting.info.description === `${setting.info.plugin} ${field}.`
          })
          .map(setting => setting.info.key)
        assert.deepStrictEqual(placeholder, [])
        const tooShort = registry
          .filter(setting => setting.info.description.trim().length < 20)
          .map(setting => `${setting.info.key}: ${setting.info.description}`)
        assert.deepStrictEqual(tooShort, [])
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it('the description is the one its Schema annotation carries', () => {
    const settingsOf = settings('/tmp')
    const portalBurst = settingsOf.find(setting => setting.info.key === 'relay.portalBurst')
    assert.isDefined(portalBurst)
    assert.include(portalBurst.info.description, 'Portal records the installation')
  })
})
