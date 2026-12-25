import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { phoneTargets } from '@notrecode/web-plugin/design'
import { Effect } from 'effect'
import { ProcessesMessage, ProcessesNoDeps } from '../src/ui/processes.ts'

/**
 * The Processes panel on a phone (`apps/web/DESIGN.md`, "Phone" 2: 44 px for every control). The Start form's two fields
 * are the panel's only free-text controls, and a browser paints a bare `<input>` 32 px tall: the panel has to carry the
 * shared phone rule (`phoneTargets`, `@notrecode/web-plugin/design`) that lifts every control inside it to the 44 px
 * target. Measured at 390 px in Chromium before the change: `#process-name` and `#process-command` 328 × 32. After:
 * 328 × 44. The rule is the preset's `phone` condition (`@media (max-width: 767px)`), which
 * `apps/web/test/styles.test.ts` proves folds into the atomic stylesheet.
 *
 * Red-first: before the change the panel's root carried `settingsPanel` alone, so both fields stayed 32 px browser boxes.
 */
describe('the Processes panel on a phone', () => {
  it.effect('lifts its fields to the 44 px touch target with the shared phone rule', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(ProcessesNoDeps, {})
      scene
        .subscription(Subscription.keyOf('processes', 0), ProcessesMessage.Loaded({ rows: [] }))
        .expect(Locator.attr('id', 'processes-panel'))
        .toHaveAttribute('class', new RegExp(`(?:^|\\s)${phoneTargets}(?:\\s|$)`))
      // The two fields the rule has to reach are still the Start form's own.
      scene.expect(Locator.attr('id', 'process-name')).toHaveAttribute('type', 'text')
      scene.expect(Locator.attr('id', 'process-command')).toHaveAttribute('type', 'text')
    }),
  )
})
