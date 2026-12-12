import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { phoneTargets } from '@notrecode/web-plugin/design'
import { Effect } from 'effect'
import { LoadRuns, RunsMessage, RunsNoDeps, runsUrl } from '../src/ui/runs.ts'

/**
 * The Runs panel on a phone (`apps/web/DESIGN.md`, "Phone" 2: 44 px for every control). The panel draws a filter field
 * and a Refresh button above rows that each open a trace; a browser paints a bare `<input>` 32 px tall, so the panel has to
 * carry the shared phone rule (`phoneTargets`, `@notrecode/web-plugin/design`) that lifts every control inside it to the
 * 44 px target. Measured at 390 px in Chromium before the change: `#runs-filter` 358 × 32. After: 358 × 44, in light and
 * dark. The rule itself is the preset's `phone` condition (`@media (max-width: 767px)`), which
 * `apps/web/test/styles.test.ts` proves folds into the atomic stylesheet.
 *
 * Red-first: before the change the panel's root carried `settingsPanel` alone, so the field stayed a 32 px browser box.
 */
describe('the Runs panel on a phone', () => {
  it.effect('lifts its fields to the 44 px touch target with the shared phone rule', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(RunsNoDeps, {})
      scene
        .resolve(runsUrl.reading, runsUrl.defaults)
        .resolve(LoadRuns, RunsMessage.Loaded({ rows: [], titles: [], now: 0 }))
        .expect(Locator.attr('id', 'runs-panel'))
        .toHaveAttribute('class', new RegExp(`(?:^|\\s)${phoneTargets}(?:\\s|$)`))
      // The field the rule has to reach is still the panel's own filter, drawn in the same render.
      scene.expect(Locator.attr('data-runs-filter')).toHaveAttribute('type', 'search')
    }),
  )
})
