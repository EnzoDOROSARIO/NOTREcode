import { assert } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Cause, Effect, Exit, type Schema } from 'effect'

/** What the files that measure drawn boxes in a real browser share: the server's door, a control's box and a thumb's target. */

/** The dev server's door, as the page's own connection calls it. */
export const door = (page: Page) =>
  Effect.gen(function* () {
    const meta = (name: string) => Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content'))
    const server = (yield* meta('notrecode-server')) ?? ''
    const token = (yield* meta('notrecode-token')) ?? ''

    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/** Waits for the first of `selector`'s elements to be drawn: a cold dev server compiles a panel on its first open. */
export const seeFirst = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ timeout: 30_000 }))

/** The first element of `selector`, drawn and measured. */
export const boxOf = (page: Page, selector: string) =>
  Effect.gen(function* () {
    yield* seeFirst(page, selector)
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())

    return box ?? (yield* Effect.die(new Error(`${selector} has no box`)))
  })

/** Every element of `selector` is at least 44 px high (half a pixel of rounding), and there are at least `least` of them. */
export const areTouchTargets = (page: Page, selector: string, least = 1) =>
  Effect.gen(function* () {
    yield* seeFirst(page, selector)
    const heights = yield* Effect.promise(() => page.locator(selector).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
    assert.isAtLeast(heights.length, least, `${selector} is drawn`)
    for (const height of heights) assert.isAtLeast(height, 43.5, `${selector} is a 44 px target on a phone`)
  })

/** An icon button, whose width is a target too. */
export const isSquareTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    yield* areTouchTargets(page, selector)
    assert.isAtLeast((yield* boxOf(page, selector)).width, 43.5, `${selector} is 44 px wide on a phone`)
  })

/** Checks every named claim, also after one failed, so a red run names each box that broke and not only the first. */
export const everyClaim = <E, R>(claims: Readonly<Record<string, Effect.Effect<unknown, E, R>>>) =>
  Effect.gen(function* () {
    const broken: Array<string> = []
    for (const [name, claim] of Object.entries(claims)) {
      const exit = yield* Effect.exit(claim)
      if (Exit.isFailure(exit)) broken.push(`${name}: ${Cause.pretty(exit.cause).split('\n')[0]}`)
    }
    assert.deepStrictEqual(broken, [], 'every claim holds')
  })
