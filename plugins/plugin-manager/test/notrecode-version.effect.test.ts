// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { EffectiveSetting, SettingInfo } from '@notrecode/config/contracts'
import { ConfigMessage, ConfigNoDeps } from '@notrecode/config/settings-form'
import { Effect, Schema } from 'effect'

const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

const info = (fields: Omit<Partial<SettingInfo>, 'key' | 'jsonSchema'> & { readonly key: string; readonly jsonSchema: Schema.Json }): SettingInfo => ({
  plugin: 'x',
  description: '',
  path: [fields.key],
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: null,
  env: null,
  ...fields,
  jsonSchema: Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(fields.jsonSchema),
})

const setting = (fields: Omit<Partial<EffectiveSetting>, 'key' | 'value'> & { readonly key: string; readonly value: Schema.Json }): EffectiveSetting => ({
  plugin: 'x',
  source: 'default',
  default: null,
  hasDefault: true,
  modified: false,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
  ...fields,
})

const poll = info({ key: 'runs.pollIntervalMillis', description: 'How often a run checks its work.', jsonSchema: jsonOf(Schema.Int) })
const pollValue = setting({ key: 'runs.pollIntervalMillis', value: 1000 })
const every = { plugin: '', query: '', modifiedOnly: false }

describe('Settings › General › About', () => {
  /** Owner r26 #5: General names which notrecode runs, the commit linked to GitHub, and when it was made. */
  it.effect('scene: General’s About shows the version, the linked commit and the release time; unknown reads as unknown', () =>
    Effect.gen(function* () {
      const commit = 'a'.repeat(40)
      const stamped = {
        version: '0.0.2',
        commit,
        commitUrl: `https://github.com/astahmer/notrecode/commit/${commit}`,
        releasedAt: '2026-12-05T09:30:00Z',
        source: 'build' as const,
      }
      const s = yield* HtmlScene.make(ConfigNoDeps, every)
      s.subscription(
        'config:0',
        ConfigMessage.Loaded({ plugins: [{ id: 'x', description: '', settings: [poll] }], settings: [pollValue], themes: [], version: stamped }),
      )
        .expect(Locator.attr('data-version', '0.0.2'))
        .toHaveText('NOTREcode 0.0.2')
        .expect(Locator.attr('id', 'config-version-commit'))
        .toHaveAttribute('href', `https://github.com/astahmer/notrecode/commit/${commit}`)
        .expect(Locator.attr('id', 'config-version-commit'))
        .toHaveText('aaaaaaaaaaaa')
        .expect(Locator.attr('id', 'config-version-released'))
        .toHaveText('2026-12-05 09:30')
      const unknown = yield* HtmlScene.make(ConfigNoDeps, every)
      unknown
        .subscription(
          'config:0',
          ConfigMessage.Loaded({
            plugins: [{ id: 'x', description: '', settings: [poll] }],
            settings: [pollValue],
            themes: [],
            version: { version: '0.0.2', commit: null, commitUrl: null, releasedAt: null, source: 'unknown' },
          }),
        )
        .expect(Locator.attr('id', 'config-version-released'))
        .toHaveText('Unknown')
        .expect(Locator.attr('id', 'config-version-commit'))
        .toBeAbsent()
      // A plugin's own form names no version.
      const form = yield* HtmlScene.make(ConfigNoDeps, { ...every, plugin: 'x' })
      form
        .subscription(
          'config:0',
          ConfigMessage.Loaded({ plugins: [{ id: 'x', description: '', settings: [poll] }], settings: [pollValue], themes: [], version: stamped }),
        )
        .expect(Locator.attr('id', 'config-version'))
        .toBeAbsent()
    }),
  )
})
