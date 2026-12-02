import type { Page } from '@playwright/test'
import { Effect } from 'effect'

/**
 * A finished run folds its settled tool calls under one "Worked for" row (`timeline.ts` `foldWork`). A case that reads a
 * finished run's tool rows opens the folds first: it waits for the fold the settled run draws, then opens each one.
 */
export const openFolds = (page: Page) =>
  Effect.promise(async () => {
    const folds = page.locator('[data-part="fold"][aria-expanded="false"]')
    await folds.first().waitFor({ timeout: 30_000 })
    for (const fold of await folds.all()) await fold.click()
  })
