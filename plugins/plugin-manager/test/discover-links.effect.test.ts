// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { afterEach, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { MarketEntry } from '../src/contracts.ts'
import { DiscoverMessage, DiscoverNoDeps, discoverUrl, LoadCatalog, LoadSteps } from '../src/ui/discover/discover.ts'

const entry = (id: string): MarketEntry => ({
  id,
  name: id[0]?.toUpperCase() + id.slice(1),
  description: `${id} does a thing`,
  kind: 'builtin',
  status: 'enabled',
  version: '1.0.0',
  source: 'builtin',
  area: 'general',
  tags: [],
  icon: null,
  core: false,
  onboarding: 0,
  pitch: null,
  useCases: [],
  features: [],
  screenshots: [],
  install: null,
  path: null,
  integrity: null,
  signature: null,
  signer: null,
  listedBy: null,
  recommended: false,
  updatedAt: null,
})

const scene = () =>
  Effect.map(HtmlScene.make(DiscoverNoDeps, {}), s =>
    s
      .resolve(discoverUrl.reading, discoverUrl.defaults)
      .resolve(LoadCatalog, DiscoverMessage.CatalogLoaded({ entries: [entry('starters')] }))
      .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] })),
  )

afterEach(() => globalThis.history.replaceState(null, '', '/'))

describe('Discover links', () => {
  it.effect('Cmd/Ctrl-click and middle-click open a plugin card in a background tab, Shift-click splits beside it', () =>
    Effect.gen(function* () {
      const s = yield* scene()
      const pointer = { button: 0, shift: false, ctrl: false, alt: false, meta: false, pointerType: 'mouse' }
      const target = Locator.attr('id', 'discover-open-starters')
      s.fire(target, 'click', { ...pointer, meta: true }).emitted(
        IslandEvents.OpenPanel({ kind: 'discover', params: { plugin: 'starters' }, background: true }),
      )
      s.fire(target, 'click', { ...pointer, ctrl: true }).emitted(
        IslandEvents.OpenPanel({ kind: 'discover', params: { plugin: 'starters' }, background: true }),
      )
      s.fire(target, 'pointerdown', { ...pointer, button: 1 }).emitted(
        IslandEvents.OpenPanel({ kind: 'discover', params: { plugin: 'starters' }, background: true }),
      )
      s.fire(target, 'click', { ...pointer, shift: true }).emitted(IslandEvents.OpenPanel({ kind: 'discover', params: { plugin: 'starters' }, beside: true }))
    }),
  )
})
