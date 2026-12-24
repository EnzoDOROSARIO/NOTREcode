// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { KitCatalogs } from '../src/catalog.ts'
import KitIsland, { CopySnippet, Kit, KitMessage, KitNoDeps, kitUrl, LoadCatalog, LoadExamples, registerExamples } from '../src/ui/kit.ts'

const loadedCatalog = Effect.gen(function* () {
  const loaded = yield* KitCatalogs.load()

  registerExamples(loaded)
  return KitCatalogs.of(loaded)
})

type KitScene = Effect.Success<ReturnType<typeof HtmlScene.make<typeof KitNoDeps>>>
const opened = (s: KitScene, catalog: Effect.Success<typeof loadedCatalog>) =>
  s
    .resolve(kitUrl.reading, kitUrl.defaults)
    .resolve(LoadCatalog, KitMessage.Loaded({ catalog }))
    .resolve(LoadExamples, KitMessage.ExamplesLoaded({ failures: [] }))

describe('UI kit panel', () => {
  it.effect('is the island the panel kind names', () =>
    Effect.sync(() => {
      if (KitIsland.component !== Kit) throw new Error('the island exports another component')
    }),
  )

  it.effect('scene: asks for the catalog only once the address is read, so a component opened as the kit appears stays open', () =>
    Effect.gen(function* () {
      const catalog = yield* loadedCatalog
      const s = yield* HtmlScene.make(KitNoDeps, {})
      s.expectExact(kitUrl.reading, LoadExamples)
        .expect(Locator.attr('data-kit-item'))
        .toBeAbsent()
        .resolve(kitUrl.reading, kitUrl.defaults)
        .resolve(LoadCatalog, KitMessage.Loaded({ catalog }))
        .resolve(LoadExamples, KitMessage.ExamplesLoaded({ failures: [] }))
        .click(Locator.attr('data-kit-item', 'c:panel'))
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.attr('data-kit-example', 'panel/header'))
        .toExist()
    }),
  )

  it.effect('scene: lists tokens and components by group, searches, opens a component and draws its live examples', () =>
    Effect.gen(function* () {
      const catalog = yield* loadedCatalog
      const s = yield* HtmlScene.make(KitNoDeps, {})
      opened(s, catalog)
        .expect(Locator.attr('data-kit-overview'))
        .toExist()
        .expect(Locator.attr('data-kit-item', 't:semantic'))
        .toHaveText(/Colors/u)
        .expect(Locator.attr('data-kit-item', 'c:button'))
        .toExist()
        .type(Locator.attr('id', 'ui-kit-search'), 'dialog')
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.attr('data-kit-item', 'c:button'))
        .toBeAbsent()
        .expect(Locator.attr('data-kit-item', 'c:alert-dialog'))
        .toExist()
        .type(Locator.attr('id', 'ui-kit-search'), 'zzz-nothing')
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.attr('data-kit-no-match'))
        .toExist()
        .type(Locator.attr('id', 'ui-kit-search'), '')
        .resolve(kitUrl.writing, undefined)
        .click(Locator.attr('data-kit-item', 'c:button'))
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.attr('data-ui-kit'))
        .toHaveAttribute('data-kit-selected', 'true')
        .expect(Locator.attr('data-kit-example', 'button/disabled'))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-kit-example', 'button/primary'), Locator.text('Approve')))
        .toExist()
        .click(Locator.inside(Locator.attr('data-kit-example', 'button/primary'), Locator.text('Approve')))
        .expect(Locator.attr('data-kit-actions'))
        .toHaveText(/Button: Pressed Approve/u)
        .click(Locator.attr('data-kit-code-toggle', 'button/primary'))
        .expect(Locator.attr('data-kit-code', 'button/primary'))
        .toHaveText(/buttonClasses\.primary/u)
        .click(Locator.attr('data-kit-copy', 'button/primary'))
        .expectExact(
          CopySnippet.make({
            key: 'button/primary',
            text: catalog.components.find(c => c.id === 'button')?.examples.find(e => e.id === 'primary')?.code ?? '',
          }),
        )
        .resolve(CopySnippet, KitMessage.Copied({ key: 'button/primary' }))
        .expect(Locator.attr('data-kit-copy', 'button/primary'))
        .toHaveText('Copied')
    }),
  )

  it.effect('scene: the dark scheme repaints the previews with the dark semantic colors, and 390 px narrows them', () =>
    Effect.gen(function* () {
      const catalog = yield* loadedCatalog
      const dark = catalog.tokens.find(group => group.id === 'semantic')?.tokens.find(token => token.name === 'bg')?.paints[0]?.dark ?? ''
      const s = yield* HtmlScene.make(KitNoDeps, {})
      opened(s, catalog)
        .click(Locator.attr('data-kit-item', 'c:switch'))
        .resolve(kitUrl.writing, undefined)
        .click(Locator.attr('data-kit-scheme', 'dark'))
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.attr('data-kit-scheme', 'dark'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.inside(Locator.attr('data-kit-example', 'switch/on-off'), Locator.attr('data-kit-canvas')))
        .toExist()
        .click(Locator.attr('data-kit-width', 'phone'))
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.inside(Locator.attr('data-kit-example', 'switch/on-off'), Locator.attr('data-kit-canvas')))
        .toHaveAttribute('data-kit-width', 'phone')
      if (dark === '') throw new Error('no dark bg token')
      s.expect(Locator.inside(Locator.attr('data-kit-example', 'switch/on-off'), Locator.attr('data-kit-stage'))).toHaveAttribute(
        'style',
        new RegExp(`--notre-color-bg:\\s*${dark};`, 'u'),
      )
    }),
  )

  it.effect('scene: a token group shows each token with its variable', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KitNoDeps, {})
      opened(s, yield* loadedCatalog)
        .click(Locator.attr('data-kit-item', 't:radii'))
        .resolve(kitUrl.writing, undefined)
        .expect(Locator.attr('data-kit-token', 'radii.md'))
        .toHaveText(/md--notre-radius-md4px/u)
        .click(Locator.attr('data-kit-copy', '--notre-radius-md'))
        .expectExact(CopySnippet.make({ key: '--notre-radius-md', text: 'var(--notre-radius-md)' }))
        .resolve(CopySnippet, KitMessage.Copied({ key: '--notre-radius-md' }))
        .expect(Locator.attr('data-kit-copy', '--notre-radius-md'))
        .toHaveText('Copied')
    }),
  )

  it.effect('scene: two panels keep their own search and selection', () =>
    Effect.gen(function* () {
      const catalog = yield* loadedCatalog
      const first = yield* HtmlScene.make(KitNoDeps, {})
      const second = yield* HtmlScene.make(KitNoDeps, {})
      opened(first, catalog).click(Locator.attr('data-kit-item', 'c:menu')).resolve(kitUrl.writing, undefined)
      opened(second, catalog).type(Locator.attr('id', 'ui-kit-search'), 'radius').resolve(kitUrl.writing, undefined)
      first.expect(Locator.attr('data-kit-component', 'menu')).toExist().expect(Locator.attr('id', 'ui-kit-search')).toHaveValue('')
      second.expect(Locator.attr('data-kit-overview')).toExist().expect(Locator.attr('data-kit-item', 'c:menu')).toBeAbsent()
    }),
  )
})
