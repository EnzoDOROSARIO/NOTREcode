import { Effect } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { distributionBuiltins } from '@notrecode/runtime'
import { assert, describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '../src/builtin.ts'
import { SettingsCatalog } from '../src/index.ts'
import { Option, Schema } from 'effect'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

const registry = SettingsCatalog.make({ builtins: withConfigBuiltin(builtinPlugins) })

/**
 * A built-in config field's `description` and `default` reach the registry only from the annotated Schema: annotating
 * after a decoding default (`Schema.withDecodingDefaultKey`) puts both on the decoded side, where the JSON Schema the
 * registry reads drops them, and both `notre config search` and the settings `info` fall back to `<plugin> <field>.`.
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
   * because only the prose knew the default; the form and `notre config get` read the annotated one.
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

  /**
   * Owner screenshot 2026-12-16: Settings › Improve drew every collector as Off while its own text said "Default on",
   * because the nested switches had no annotated default and the parent object no default value.
   */
  it('gives the self-improve collectors their on/off defaults, not only the prose', () => {
    const collectors = registry.byKey.get('self-improve.collectors')?.info
    assert.isDefined(collectors)
    assert.deepStrictEqual(collectors?.default, { failures: true, slow: true, queries: false, runs: true, corrections: true })
    const properties = Schema.decodeUnknownSync(
      Schema.Struct({
        properties: Schema.Struct({
          failures: Schema.Struct({ default: Schema.Boolean }),
          slow: Schema.Struct({ default: Schema.Boolean }),
          queries: Schema.Struct({ default: Schema.Boolean }),
          runs: Schema.Struct({ default: Schema.Boolean }),
          corrections: Schema.Struct({ default: Schema.Boolean }),
        }),
      }),
    )(collectors?.jsonSchema)
    assert.deepStrictEqual(
      [
        properties.properties.failures.default,
        properties.properties.slow.default,
        properties.properties.queries.default,
        properties.properties.runs.default,
        properties.properties.corrections.default,
      ],
      [true, true, false, true, true],
    )
  })

  /** Owner round 18 (img2): Decisions › Allowed › Sample rate reached the form with no bounds, description, default or unit. */
  it('gives the decision log sample share its bounds, default and unit', () => {
    const allowed = registry.byKey.get('decisions.allowed')?.info
    assert.isDefined(allowed)
    const field = Schema.decodeUnknownOption(Schema.Struct({ properties: Schema.Struct({ samplePercent: Schema.Json }) }))(allowed?.jsonSchema)
    // Effect nests the checked keywords in `allOf` once an `x-` annotation rides along; the form reads both forms alike.
    assert.isTrue(Option.isSome(field))
    const keywords = JSON.stringify(Option.getOrNull(field))
    for (const keyword of ['"minimum":0', '"maximum":100', '"default":100', '"x-unit":"%"']) assert.include(keywords, keyword)
  })
})
