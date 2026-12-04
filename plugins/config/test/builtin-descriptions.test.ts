import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins } from '@maocode/runtime'
import { capabilityBuiltins } from '../../../packages/capability-builtins/src/builtins.ts'
import { withConfigBuiltin } from '../src/builtin.ts'
import { SettingsCatalog } from '../src/index.ts'

/**
 * The capability entries are a profile's (`apps/cli/src/profile.ts` composes them): the agent runtimes' own config
 * reaches the settings registry through them, and nothing else in this package boots one, so the test composes the
 * declaration directly; no entry's `load` runs here.
 */
const capabilityEntries = capabilityBuiltins({
  project: '/p/maocode',
  platform: NodeServices.layer,
  enabled: new Set(),
  scriptedTurns: undefined,
})

const registry = SettingsCatalog.make({ builtins: withConfigBuiltin([...builtinPlugins, ...capabilityEntries]) })

/**
 * A built-in config field's `description` and `default` reach the registry only from the annotated Schema: annotating
 * after a decoding default (`Schema.withDecodingDefaultKey`) puts both on the decoded side, where the JSON Schema the
 * registry reads drops them, and both `mao config search` and the settings `info` fall back to `<plugin> <field>.`.
 */
describe('built-in config field descriptions', () => {
  it('keeps the description and the default of a field annotated before its decoding default', () => {
    const auth = registry.byKey.get('agent-runtimes.auth')?.info
    assert.isDefined(auth)
    assert.include(auth?.description ?? '', 'oidc (default)')
    assert.strictEqual(auth?.default, 'oidc')
    assert.strictEqual(auth?.hasDefault, true)
    assert.include(auth?.jsonSchema['enum'] ?? [], 'oidc')
  })

  /**
   * Dogfood 2026-12-04 #1: Settings drew `Page actions … Default true.` and `Probe on select … Default true.` as Off,
   * because only the prose knew the default; the form and `mao config get` read the annotated one.
   */
  it('gives every switch its description calls on by default an annotated default of true', () => {
    const onByDefault = [...registry.byKey.values()]
      .map(entry => entry.info)
      .filter(info => info.jsonSchema['type'] === 'boolean' && /Default true|On by default/u.test(info.description))
    assert.includeMembers(
      onByDefault.map(info => info.key),
      ['webmcp.pageActions', 'webmcp.operations', 'ai-accounts.probeOnSelect'],
    )
    assert.deepStrictEqual(
      onByDefault.filter(info => info.default !== true).map(info => info.key),
      [],
    )
  })
})
