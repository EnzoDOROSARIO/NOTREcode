// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { DiscoverProjection } from '@maocode/discover-ui/catalog'
import type { OnboardingReport } from '@maocode/plugin-manager/contracts'
import { ChunkLoadFailed, loadChunk } from '@maocode/web-plugin/chunk-load'
import { Effect } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { catalogUrl, readCatalog } from '../src/web/catalog-read.ts'
import { LoadOnboarding, OnboardingMessage, OnboardingNoDeps } from '../src/web/views/onboarding-component.ts'

/**
 * The page's loads that can fail without the page being wrong: the docs build's `catalog.json` and the chunks a view
 * fetches on first use. A build replaced under an open page, or a dev server answering an unknown path with its own
 * HTML, used to reach the panels as an empty object or a dead fiber; both are typed failures with the one step that
 * repairs them, and the card shows that step rather than claiming the build documents nothing.
 */

/** A projection as the docs build writes it: one documented plugin, which is all these reads look at. */
const projection: DiscoverProjection = {
  version: 1,
  entries: [
    {
      id: 'goals',
      source: 'builtin',
      description: 'goals does a thing',
      pitch: 'keep a goal in view while you work',
      readme: null,
      version: '1.0.0',
      enabledByDefault: true,
      permissions: [],
      operations: ['goals.list'],
      settings: [],
      keySettings: [],
      useCases: [],
      screenshots: [],
      recordings: [],
      features: [],
      featuresSource: 'none',
      missing: [],
    },
  ],
  media: [],
}

/** One answer at the catalog's address: the status and the body a page served there really answers with. */
const serving = (options: { readonly status?: number; readonly body: string }) =>
  HttpClient.make(request =>
    Effect.sync(() =>
      HttpClientResponse.fromWeb(request, new Response(options.body, { status: options.status ?? 200, headers: { 'content-type': 'application/json' } })),
    ),
  )

/** The read through the client a page's mount provides, as the panels run it. */
const read = (options: { readonly status?: number; readonly body: string }) =>
  readCatalog(catalogUrl()).pipe(Effect.provideService(HttpClient.HttpClient, serving(options)))

describe('the catalog a page serves', () => {
  it.effect('reads the projection served beside the page', () =>
    Effect.gen(function* () {
      const catalog = yield* read({ body: JSON.stringify(projection) })
      assert.deepStrictEqual(
        catalog.entries.map(entry => entry.id),
        ['goals'],
      )
    }),
  )

  // A dev server answers an unknown path with the app's own index: a 200 that is not the catalog is a broken build, and
  // the panel says which command writes it instead of drawing an empty catalog.
  it.effect('a page that answers HTML fails as unreachable, with the build command as the hint', () =>
    Effect.gen(function* () {
      const failure = yield* read({ body: '<!doctype html><html><body><div id="app"></div></body></html>' }).pipe(Effect.flip)
      assert.strictEqual(failure._tag, 'CatalogUnreachable')
      assert.include(failure.hint, 'node --run docs:build')
    }),
  )

  it.effect('an address nobody serves fails as unreachable, naming the path', () =>
    Effect.gen(function* () {
      const failure = yield* read({ status: 404, body: 'not found' }).pipe(Effect.flip)
      assert.strictEqual(failure._tag, 'CatalogUnreachable')
      assert.include(failure.message, '/catalog.json')
    }),
  )

  // The card reads the same file for its steps' feature lines: without one it keeps its checklist and says nothing about
  // the docs build, a developer's step (dogfood 2026-12-04 #8).
  it.effect('the first-run card keeps its checklist and names no build step when the catalog read failed', () =>
    Effect.gen(function* () {
      const report: OnboardingReport = { complete: false, steps: [] }
      const s = yield* HtmlScene.make(OnboardingNoDeps, { report: JSON.stringify(report) })
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report }))
        .expect(Locator.attr('id', 'onboarding'))
        .toExist()
        .expect(Locator.attr('id', 'onboarding-catalog'))
        .toBeAbsent()
    }),
  )
})

describe('a chunk the page fetches on first use', () => {
  it.effect('a rejected chunk load fails as a reload, not as a defect', () =>
    Effect.gen(function* () {
      const failure = yield* loadChunk(() => Promise.reject(new Error('Failed to fetch dynamically imported module'))).pipe(Effect.flip)
      assert.instanceOf(failure, ChunkLoadFailed)
      assert.strictEqual(failure.hint, 'reload the page')
      assert.include(failure.message, 'Failed to fetch dynamically imported module')
    }),
  )

  it.effect('a chunk that loads answers its module', () =>
    Effect.gen(function* () {
      const loaded = yield* loadChunk(() => Promise.resolve({ answer: 42 }))
      assert.strictEqual(loaded.answer, 42)
    }),
  )
})
