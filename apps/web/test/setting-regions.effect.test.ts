// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { EffectiveSetting, SettingInfo } from '@maocode/config/contracts'
import { Effect, Schema } from 'effect'
import { SettingShape } from '../src/web/views/setting-shape.ts'
import { ConfigMessage, ConfigNoDeps, LoadConfig, SetConfigValue } from '../src/web/views/config-component.ts'

/**
 * Settings › General › Page regions after the r85 forms round (owner: a record keyed by region id, each region three token
 * lists of raw ids). Page regions is its own setting now (`web.regions.page`), and its schema names the slot items as
 * the page's names (`x-regions`): one card per region, the items' own names in Shown, the rest in Available, the id
 * on the caption only, and an item whose plugin is not loaded kept where it is with the id it has.
 */

const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

/** `web.regions`' schema as the registry sends it: its item source and the page's own region names. */
const regionsSchema = {
  ...(jsonOf(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        hidden: Schema.optionalKey(Schema.Array(Schema.String)),
        order: Schema.optionalKey(Schema.Array(Schema.String)),
        shown: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ) as Record<string, Schema.Json>),
  'x-regions': {
    'statusbar.items': { title: 'Status bar', slot: 'statusbar.items', items: { 'host-monitor.memory': 'Memory', sessions: 'Session length' } },
    'shell.notices': { title: 'Notices', slot: 'shell.notices', items: {} },
  },
} as Schema.Json

const info = (fields: { readonly key: string; readonly jsonSchema: Readonly<Record<string, Schema.Json>> }): SettingInfo => ({
  plugin: 'web',
  description: '',
  path: fields.key.split('.'),
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: {},
  env: null,
  ...fields,
})

const setting = (key: string, value: Schema.Json): EffectiveSetting =>
  ({
    plugin: 'web',
    source: 'installation',
    default: {},
    hasDefault: true,
    modified: true,
    layers: [],
    apply: 'live',
    scopes: ['installation'],
    secret: false,
    description: '',
    note: null,
    scopesAhead: [],
    key,
    value,
  }) as unknown as EffectiveSetting

/** `web.regions`' JSON Schema as the registry sends it: the layout record, its items' source and the page's regions. */
const infos = [info({ key: 'web.regions', jsonSchema: regionsSchema as unknown as Readonly<Record<string, Schema.Json>> })]

const loaded = ConfigMessage.Loaded({
  plugins: [{ id: 'web', title: 'Web', description: '', settings: infos }],
  settings: [setting('web.regions', { 'statusbar.items': { hidden: ['sessions'], shown: ['host-monitor.cpu'], order: ['host-monitor.memory'] } })],
  themes: [],
})

const card = (region: string) => Locator.attr('data-region-card', region)
const zone = (region: string, shown: 'shown' | 'available') => Locator.inside(card(region), Locator.attr('data-region-zone', shown))
const zoneItem = (region: string, shown: 'shown' | 'available', id: string) => Locator.inside(zone(region, shown), Locator.attr('data-region-item', id))

describe('Settings › Page regions is one card per region with names, not three lists of ids', () => {
  it('the shape keeps each region’s name and the names of its items', () => {
    const shape = SettingShape.of(infos[0]?.jsonSchema ?? null)
    assert.strictEqual(shape.kind, 'record')
    if (shape.kind !== 'record') return
    assert.deepStrictEqual(
      [...(shape.regions ?? new Map())],
      [
        ['statusbar.items', { title: 'Status bar', slot: 'statusbar.items', items: { 'host-monitor.memory': 'Memory', sessions: 'Session length' } }],
        ['shell.notices', { title: 'Notices', slot: 'shell.notices', items: {} }],
      ],
    )
  })

  it.effect('a card per region splits the region into Shown and Available, under each item’s own name', () =>
    Effect.gen(function* () {
      // General is the web UI's own settings: the form scoped to `web` draws it.
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: 'web', query: '', modifiedOnly: false })
      s.resolve(LoadConfig, loaded)
        .expect(card('statusbar.items'))
        .toExist()
        // The region's own name as the title, its technical id beside it: the card, not a token list of ids.
        // Its own name and its id head the card; the saved order comes first and the hidden item sits in Available
        // (by its raw id until the slot answers with names).
        .expect(card('statusbar.items'))
        .toHaveText(/^Status barstatusbar\.itemsShown \(1\)Memory/)
        .expect(zoneItem('statusbar.items', 'shown', 'host-monitor.memory'))
        .toExist()
        .expect(zoneItem('statusbar.items', 'available', 'sessions'))
        .toExist()
        .expect(zoneItem('statusbar.items', 'available', 'sessions'))
        .toExist()
    }),
  )

  it.effect('Hide and Add write the region’s item lists, one click each', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfigNoDeps, { plugin: 'web', query: '', modifiedOnly: false })
      s.resolve(LoadConfig, loaded)
        .click(Locator.inside(zone('statusbar.items', 'shown'), Locator.attr('data-region-item-action', 'host-monitor.memory/hide')))
        .expectExact(
          SetConfigValue.make({
            scope: null,
            key: 'web.regions',
            value: { 'statusbar.items': { hidden: ['sessions'], shown: ['host-monitor.cpu'], order: [] } },
          }),
        )
        .resolve(SetConfigValue, ConfigMessage.Saved({ key: 'web.regions', notice: 'Saved' }))
        .resolve(LoadConfig, loaded)
    }),
  )
})
