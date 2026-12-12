// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { OnboardingReport } from '@notrecode/plugin-manager/contracts'
import { ChunkLoadFailed, loadChunk } from '@notrecode/web-plugin/chunk-load'
import { Effect } from 'effect'
import { LoadOnboarding, OnboardingMessage, OnboardingNoDeps } from '../src/web/views/onboarding-component.ts'

/**
 * The page's loads that can fail without the page being wrong: the chunks a view fetches on first use, and the catalog
 * the first-run card reads its feature lines from. Both are typed failures, never a dead fiber or a card that claims the
 * build documents nothing.
 */

describe('a read the first-run card can do without', () => {
  // The card reads `plugins.catalog` for its steps' feature lines: without an answer it keeps its checklist and says
  // nothing about it (dogfood 2026-12-04 #8).
  it.effect('the first-run card keeps its checklist when the catalog read failed', () =>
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
