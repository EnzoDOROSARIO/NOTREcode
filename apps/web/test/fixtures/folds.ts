import type { Page } from '@playwright/test'
import { Effect } from 'effect'

/**
 * A finished run folds its settled tool calls under one "Worked for" row (`timeline.ts` `foldWork`), and settled calls
 * side by side draw as one "Ran 2 commands" group (`groupCalls`). A case that reads a finished run's tool rows opens the
 * folds first: it waits for the fold the settled run draws, opens each one, then opens each group and presses each of its
 * lines, which draws that call's whole row, open, in its place.
 */
export const openFolds = (page: Page) =>
  Effect.promise(async () => {
    const folds = page.locator('[data-part="fold"][aria-expanded="false"]')
    await folds.first().waitFor({ timeout: 30_000 })
    for (const fold of await folds.all()) await fold.click()
    // Each press redraws through the thread view: wait for the draw before reading what it drew.
    await page.waitForFunction(() => document.querySelector('[data-part="fold"][aria-expanded="false"]') === null, undefined, { timeout: 30_000 })
    for (const group of await page.locator('[data-part="calls-head"][aria-expanded="false"]').all()) await group.click()
    await page.waitForFunction(() => document.querySelector('[data-part="calls-head"][aria-expanded="false"]') === null, undefined, { timeout: 30_000 })
    const lines = page.locator('[data-part="call-line"]')
    for (let left = await lines.count(); left > 0; left = await lines.count()) {
      await lines.first().click()
      await page.waitForFunction(count => document.querySelectorAll('[data-part="call-line"]').length < count, left, { timeout: 30_000 })
    }
  })
