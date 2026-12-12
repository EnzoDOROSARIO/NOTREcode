import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { copyUrlCommand, copyUrlLauncher } from '../src/ui-metadata.ts'
import { Configure, Copy, CopyUrlMessage, CopyUrlNoDeps, ReadUrl, Settle } from '../src/ui/copy-url.ts'

const url = 'http://192.168.1.44:7340'

describe('Copy the NOTREcode URL', () => {
  it('the rail foot link (DSH’s Copy URL for agents) is the plugin’s island, right before the QR; the palette keeps its Copy command', () => {
    assert.deepStrictEqual(copyUrlLauncher.source, { _tag: 'Island', module: '@notrecode/web-app/ui/copy-url' })
    assert.strictEqual(copyUrlLauncher.slot, 'shell.rail-foot')
    assert.strictEqual(copyUrlLauncher.icon, 'link')
    assert.isTrue(copyUrlLauncher.rank < 550, 'the link sits before the QR (web-auth’s Pair a phone, rank 550), as in DSH')
    assert.deepStrictEqual(copyUrlCommand.run, { _tag: 'Copy', operation: 'runtime.info', input: {}, field: 'server.url' })
    assert.strictEqual(copyUrlCommand.authority, 'human')
  })

  // Owner round 35 #2: the rail foot's link seemed to do nothing. dshfiles copies the address it already holds on the
  // press and swaps the link for a check for 1.5 s.
  it.effect('scene: copies the address it read at mount on the press, shows a check, and the link again 1.5 s later', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CopyUrlNoDeps, {})
      s.resolve(Configure, CopyUrlMessage.Configured({ compact: true }))
        .resolve(ReadUrl, CopyUrlMessage.Read({ url }))
        .expect(Locator.attr('data-copy-url', 'idle'))
        .toHaveAttribute('aria-label', 'Copy the NOTREcode URL')
        .click(Locator.attr('id', 'copy-url'))
        .expectExact(Copy.make({ url }))
        .resolve(Copy, CopyUrlMessage.Copied({ ok: true, url }))
        .expect(Locator.attr('data-copy-url', 'copied'))
        .toHaveAttribute('aria-label', 'Copied')
        .expectExact(Settle.make())
        .resolve(Settle, CopyUrlMessage.Settled())
        .expect(Locator.attr('data-copy-url', 'idle'))
        .toExist()
    }),
  )

  it.effect('scene: the phone menu row says Copied; a refused clipboard names the address to copy by hand', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CopyUrlNoDeps, {})
      s.resolve(Configure, CopyUrlMessage.Configured({ compact: false }))
        .resolve(ReadUrl, CopyUrlMessage.Read({ url }))
        .expect(Locator.attr('id', 'copy-url'))
        .toHaveText('Copy the NOTREcode URL')
        .click(Locator.attr('id', 'copy-url'))
        .resolve(Copy, CopyUrlMessage.Copied({ ok: true, url }))
        .expect(Locator.attr('id', 'copy-url'))
        .toHaveText('Copied')
        .resolve(Settle, CopyUrlMessage.Settled())
        .click(Locator.attr('id', 'copy-url'))
        .resolve(Copy, CopyUrlMessage.Copied({ ok: false, url }))
        .expect(Locator.attr('data-copy-url', 'failed'))
        .toHaveAttribute('data-tip', `The browser refused the clipboard: copy ${url} by hand.`)
        .resolve(Settle, CopyUrlMessage.Settled())
    }),
  )
})
