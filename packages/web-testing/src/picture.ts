import type { Page } from '@playwright/test'
import { Host } from '@notrecode/host'
import { Effect } from 'effect'

/** The name a picture shows instead of the one of the machine it was taken on. */
const shownMachine = 'my-machine'

/** Text of the page a picture changed, with what stood there before. */
interface Changed {
  readonly node: Text
  readonly text: string
}

/**
 * Writes `shown` over each of `names` in the page's text, as whole words, and answers what stood there, for
 * `restoreNames`. Runs in the page, so it uses nothing from this module.
 */
export const coverNames = (input: { readonly names: ReadonlyArray<string>; readonly shown: string }) => {
  const word = new RegExp(`(?<![\\w-])(?:${input.names.map(name => name.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)).join('|')})(?![\\w-])`, 'giu')
  const changed: Array<Changed> = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (!(node instanceof Text)) continue
    const text = node.data
    const covered = text.replace(word, () => input.shown)
    if (covered === text) continue
    changed.push({ node, text })
    node.data = covered
  }

  return changed
}

/** Puts back what `coverNames` wrote over, where the page has not written something new since. Runs in the page. */
export const restoreNames = (changed: ReadonlyArray<Changed>, shown: string) => {
  for (const { node, text } of changed) if (node.data.includes(shown)) node.data = text
}

/** A full-page picture for the repository, without the name of the machine it was taken on. */
export const takePicture = Effect.fn('page picture')(function* (page: Page) {
  const hostname = yield* (yield* Host).hostname
  const names = hostname === undefined ? [] : [hostname, hostname.split('.')[0] ?? hostname]
  const picture = Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled' }))
  if (names.length === 0) return yield* picture

  return yield* Effect.acquireUseRelease(
    Effect.promise(() => page.evaluateHandle(coverNames, { names, shown: shownMachine })),
    () => picture,
    changed => Effect.promise(() => changed.evaluate(restoreNames, shownMachine)),
  )
})
