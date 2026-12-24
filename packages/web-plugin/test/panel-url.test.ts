// @vitest-environment happy-dom
import { Command, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { IslandInstance } from '../src/island.ts'
import { PanelUrl } from '../src/url-state.ts'

/**
 * A plugin panel's shareable filter, sort and search ride in the address bar under its own names: two panels of one
 * kind keep two sets of values (rule 7), a value the URL cannot decode falls back to its default, and a default is
 * never written, so a link carries only what differs.
 */

const Level = Schema.Literals(['all', 'warn', 'error'])
const url = PanelUrl.make({ plugin: 'activity', fields: { q: Schema.String, level: Level }, defaults: { q: '', level: 'all' } })

const Heard = UiSchema.TaggedEnum({ ReadUrl: { q: Schema.String }, Loaded: {} })

/** A list whose answer is already there: the fastest one a panel can get. */
const LoadList = Command.make('activity/LoadList', { args: {} }, () => Effect.succeed(Heard.Loaded()))

const HeardDef = Html.component({ name: 'Heard', model: Schema.Struct({ heard: Schema.Array(Schema.String) }), message: Heard })

/** What a mounted panel hears, in order, for the two orders its `init` can list its Commands in. */
const heardBy = Effect.fn('panel hears')(function* (order: 'address first' | 'list first') {
  const address = url.load(values => Heard.ReadUrl({ q: values.q }))
  const list = LoadList.make({})
  const panel = HeardDef.make({
    init: $ => (order === 'address first' ? $.set({ heard: [] }).run(address, list) : $.set({ heard: [] }).run(list, address)),
    update: {
      ReadUrl: ($, { q }) => $.evolve({ heard: [...$.model.heard, `address ${q}`] }),
      Loaded: $ => $.evolve({ heard: [...$.model.heard, 'list'] }),
    },
    view: (h, model) => h.ol.children(model.heard.map(each => h.li.key(each).children(each))),
  })
  const element = globalThis.document.createElement('div')
  yield* BrowserHost.mountEffect(panel, {}, element, { head: false })
  const heard = Effect.sync(() => [...element.querySelectorAll('li')].map(item => item.textContent))

  return yield* heard.pipe(Effect.tap(Effect.yieldNow), Effect.repeat({ until: items => items.length === 2 }))
}, Effect.scoped)

describe('PanelUrl', () => {
  it('names a panel parameter under its plugin and instance, and a panel-less one under its plugin', () => {
    assert.strictEqual(url.nameOf({ instance: 'p3', name: 'level' }), 'p.activity.p3.level')
    assert.strictEqual(url.nameOf({ instance: '', name: 'level' }), 'p.activity.level')
  })

  it('two panels of one kind read and write their own values', () => {
    const first = PanelUrl.apply({ search: '', patch: url.patch({ instance: 'p3', values: { level: 'warn', q: 'deploy' } }) })
    const both = PanelUrl.apply({ search: first, patch: url.patch({ instance: 'p7', values: { level: 'error' } }) })
    assert.deepStrictEqual(url.decode({ instance: 'p3', search: both }), { q: 'deploy', level: 'warn' })
    assert.deepStrictEqual(url.decode({ instance: 'p7', search: both }), { q: '', level: 'error' })
    assert.deepStrictEqual(url.decode({ instance: 'p9', search: both }), { q: '', level: 'all' })
  })

  it('decodes with the Schema: a typo falls back to the default, never an error', () => {
    assert.deepStrictEqual(url.decode({ instance: 'p3', search: '?p.activity.p3.level=warnn' }), { q: '', level: 'all' })
  })

  it('a link written without a panel id opens every panel of that kind on its values, and a panel value wins', () => {
    const search = '?p.activity.level=warn&p.activity.p3.level=error'
    assert.deepStrictEqual(url.decode({ instance: 'p3', search }), { q: '', level: 'error' })
    assert.deepStrictEqual(url.decode({ instance: 'p7', search }), { q: '', level: 'warn' })
  })

  it('a default value removes its parameter, and an absent field keeps the one there', () => {
    const search = '?p.activity.p3.level=warn&p.activity.p3.q=x&other=1'
    assert.strictEqual(PanelUrl.apply({ search, patch: url.patch({ instance: 'p3', values: { level: 'all' } }) }), '?p.activity.p3.q=x&other=1')
  })

  it('a panel that writes a field takes it over from a panel-less link, whose name goes', () => {
    const search = '?p.activity.level=warn&p.activity.q=x'
    const next = PanelUrl.apply({ search, patch: url.patch({ instance: 'p3', values: { level: 'all' } }) })
    assert.strictEqual(next, '?p.activity.q=x')
    assert.deepStrictEqual(url.decode({ instance: 'p3', search: next }), { q: 'x', level: 'all' })
  })

  it.effect('writes and reads the address bar as the panel it runs in', () =>
    Effect.gen(function* () {
      const inPanel = (id: string) => Effect.provideService(IslandInstance, IslandInstance.of({ id }))
      globalThis.history.replaceState(null, '', '/?thread=t1')
      yield* url.write({ level: 'warn' }).pipe(inPanel('p3'))
      yield* url.write({ q: 'deploy' }, 'push').pipe(inPanel('p7'))
      assert.strictEqual(globalThis.location.search, '?thread=t1&p.activity.p3.level=warn&p.activity.p7.q=deploy')
      assert.deepStrictEqual(yield* url.read.pipe(inPanel('p3')), { q: '', level: 'warn' })
      assert.deepStrictEqual(yield* url.read.pipe(inPanel('p7')), { q: 'deploy', level: 'all' })
      assert.deepStrictEqual(yield* url.read, { q: '', level: 'all' }, 'outside a panel the panel-less names are read')
    }),
  )

  it.effect('a panel opening on a panel-less link takes it over, under its own names', () =>
    Effect.gen(function* () {
      const inPanel = (id: string) => Effect.provideService(IslandInstance, IslandInstance.of({ id }))
      globalThis.history.replaceState(null, '', '/?p.activity.level=warn&p.activity.p3.q=kept')
      assert.deepStrictEqual(yield* url.open.pipe(inPanel('p3')), { q: 'kept', level: 'warn' })
      assert.strictEqual(globalThis.location.search, '?p.activity.p3.q=kept&p.activity.p3.level=warn')
      // Back to its default now removes the only name that carried it.
      yield* url.write({ level: 'all' }).pipe(inPanel('p3'))
      assert.strictEqual(globalThis.location.search, '?p.activity.p3.q=kept')
      // Outside a panel nothing is taken over.
      globalThis.history.replaceState(null, '', '/?p.activity.level=warn')
      assert.deepStrictEqual(yield* url.open, { q: '', level: 'warn' })
      assert.strictEqual(globalThis.location.search, '?p.activity.level=warn')
    }),
  )

  it.effect('a slot item, one per page, keeps the panel-less names', () =>
    Effect.gen(function* () {
      globalThis.history.replaceState(null, '', '/')
      const inSlot = Effect.provideService(IslandInstance, IslandInstance.of({ id: 'slot:settings.sections/triggers#settings' }))
      yield* url.write({ level: 'warn' }).pipe(inSlot)
      assert.strictEqual(globalThis.location.search, '?p.activity.level=warn')
      assert.deepStrictEqual(yield* url.read.pipe(inSlot), { q: '', level: 'warn' })
    }),
  )

  it.effect('a panel restored under a new id takes over what its old id left, never a live sibling’s', () =>
    Effect.gen(function* () {
      const asPanel = (id: string, live: ReadonlyArray<string>) =>
        Effect.provideService(IslandInstance, IslandInstance.of({ id, live: panel => live.includes(panel) }))
      globalThis.history.replaceState(null, '', '/?p.activity.p7.level=warn&p.activity.p7.q=x')
      assert.deepStrictEqual(yield* url.open.pipe(asPanel('p5', ['p5'])), { q: 'x', level: 'warn' })
      assert.strictEqual(globalThis.location.search, '?p.activity.p5.q=x&p.activity.p5.level=warn')
      // p5 is alive: a second panel opening beside it starts on its own defaults and takes nothing.
      assert.deepStrictEqual(yield* url.open.pipe(asPanel('p9', ['p5', 'p9'])), { q: '', level: 'all' })
      assert.strictEqual(globalThis.location.search, '?p.activity.p5.q=x&p.activity.p5.level=warn')
    }),
  )

  it.effect('a panel that lists its address read first has its values before any list is there, however fast it answers', () =>
    Effect.gen(function* () {
      globalThis.history.replaceState(null, '', '/?p.activity.q=deploy')
      assert.deepStrictEqual(yield* heardBy('address first'), ['address deploy', 'list'])
      // The order the tree rule `url-state` refuses: the list is drawn, and pressable, before the address is read.
      assert.deepStrictEqual(yield* heardBy('list first'), ['list', 'address deploy'])
    }),
  )
})
