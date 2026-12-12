import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { serveSandbox } from '../sandbox/serve.ts'
import { captureLink, captureViewport, sceneClock } from './scene-captures.ts'

/**
 * The Settings › Devices confirm command at 390 px (round 5): a command wraps only at its spaces, never inside a token,
 * and a token wider than the chip is reached by scrolling the chip. The real island on the `relay-devices-phone` scene
 * draws the chip; a browser is the only place this can be proved, since it is the layout that breaks a word.
 */

describe('web: the Settings › Devices command chip on a phone', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect('wraps at spaces only and scrolls a token wider than the chip', () =>
      Effect.gen(function* () {
        const pages = yield* serveSandbox()
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          closed => Effect.promise(() => closed.close()),
        )
        const page = yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const opened = await browser.newPage({ viewport: captureViewport('390'), reducedMotion: 'reduce', colorScheme: 'dark' })
            await opened.clock.setFixedTime(sceneClock)
            await opened.goto(`${pages.url}${captureLink('relay-devices-phone', '390')}`)
            await opened.locator('[data-device="dev_tablet"] [data-command="confirm"]').waitFor()
            return opened
          }),
          opened => Effect.promise(() => opened.close()),
        )
        const chip = page.locator('[data-device="dev_tablet"] [data-command="confirm"]')
        const layout = yield* Effect.promise(() =>
          chip.evaluate(element => {
            const style = getComputedStyle(element)
            return {
              whiteSpace: style.whiteSpace,
              overflowWrap: style.overflowWrap,
              wordBreak: style.wordBreak,
              overflowX: style.overflowX,
              scrollWidth: element.scrollWidth,
              clientWidth: element.clientWidth,
            }
          }),
        )
        // `white-space: pre` offers no break opportunity inside the command, hyphens included (the old `anywhere` broke
        // `ABCD-EFGH` after its hyphen); the chip scrolls instead.
        assert.strictEqual(layout.whiteSpace, 'pre', 'the command never breaks inside a token')
        assert.strictEqual(layout.overflowWrap, 'normal', 'a token is never broken to fit the chip')
        assert.strictEqual(layout.wordBreak, 'normal', 'a token is never broken to fit the chip')
        assert.strictEqual(layout.overflowX, 'auto', 'a command wider than the chip scrolls in place')
        assert.isAbove(layout.scrollWidth, layout.clientWidth, 'at 390 px the command is wider than the chip, so it scrolls')
        const text = yield* Effect.promise(() => chip.textContent())
        assert.strictEqual(text, 'notre devices confirm dev_tablet --code ABCD-EFGH', 'the chip carries the exact command Copy copies')
        const shown = yield* Effect.promise(() => chip.innerText())
        assert.notInclude(shown, '\n', 'the rendered command is one line: no break inside a token')
      }),
    )
  })
})
