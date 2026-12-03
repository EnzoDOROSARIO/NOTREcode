import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { copyUrlCommand, copyUrlLauncher, pairPhoneLauncher, pairPhonePanel } from '../src/ui-metadata.ts'
import { MintPairing, PairPhoneMessage, PairPhoneNoDeps } from '../src/ui/pair-phone.ts'

/**
 * Pair a phone (owner round 9, DSH's sidebar QR): the rail foot's QR opens the panel, and only a person's press mints the
 * one-time sign-in link (`web.login`) it draws as a QR code.
 */

const now = 1_764_800_000_000

const pairing = (warnings: ReadonlyArray<string> = []) => ({
  link: 'http://192.168.1.44:7340/#login=abc',
  qr: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
  expiresAt: now + 10 * 60_000,
  warnings: [...warnings],
})

describe('Pair a phone', () => {
  it('the rail foot item opens the pair-phone panel the plugin contributes, right before Settings', () => {
    assert.deepStrictEqual(pairPhoneLauncher.source, { _tag: 'Command', command: 'page.panel.open', input: { kind: pairPhonePanel.id } })
    assert.strictEqual(pairPhoneLauncher.slot, 'shell.rail-foot')
    assert.isTrue(pairPhoneLauncher.rank > 500 && pairPhoneLauncher.rank < 600, 'after the theme switch (500), before Settings (600)')
    assert.strictEqual(pairPhonePanel.source.module, '@maocode/web-app/ui/pair-phone')
  })

  it('the rail foot link (DSH’s Copy URL for agents) runs a person’s copy of runtime.info’s server.url, right before the QR', () => {
    assert.deepStrictEqual(copyUrlLauncher.source, { _tag: 'Command', command: copyUrlCommand.id, input: {} })
    assert.strictEqual(copyUrlLauncher.slot, 'shell.rail-foot')
    assert.strictEqual(copyUrlLauncher.icon, 'link')
    assert.isTrue(copyUrlLauncher.rank < pairPhoneLauncher.rank, 'the link sits before the QR, as in DSH')
    assert.deepStrictEqual(copyUrlCommand.run, { _tag: 'Copy', operation: 'runtime.info', input: {}, field: 'server.url' })
    assert.strictEqual(copyUrlCommand.authority, 'human')
  })

  it.effect('scene: mints nothing until the press, then draws the QR code, the link and its expiry', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairPhoneNoDeps, {})
      s.expect(Locator.attr('data-pair-phone', 'qr'))
        .toBeAbsent()
        .click(HtmlLocator.role('button', { name: 'Show a pairing code' }))
        .expectExact(MintPairing.make())
        .resolve(MintPairing, PairPhoneMessage.Minted({ pairing: pairing(), now }))
        .expect(Locator.attr('data-pair-phone', 'qr'))
        .toHaveAttribute('src', pairing().qr)
        .expect(Locator.attr('data-pair-phone', 'link'))
        .toHaveText('http://192.168.1.44:7340/#login=abc')
        .expect(Locator.text("Scan it once with the phone's camera. It expires in 10 min."))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'New code' }))
        .expectExact(MintPairing.make())
        .resolve(MintPairing, PairPhoneMessage.Minted({ pairing: { ...pairing(), link: 'http://192.168.1.44:7340/#login=def' }, now }))
        .expect(Locator.attr('data-pair-phone', 'link'))
        .toHaveText('http://192.168.1.44:7340/#login=def')
    }),
  )

  it.effect('scene: says what the link needs and why minting failed, with the operation’s own words', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairPhoneNoDeps, {})
      s.click(HtmlLocator.role('button', { name: 'Show a pairing code' }))
        .resolve(MintPairing, PairPhoneMessage.Failed({ message: 'web.login is not exposed to this page: run `mao serve` as the owner.' }))
        .expect(Locator.attr('id', 'pair-phone-error'))
        .toHaveText('web.login is not exposed to this page: run `mao serve` as the owner.')
        .click(HtmlLocator.role('button', { name: 'Show a pairing code' }))
        .resolve(MintPairing, PairPhoneMessage.Minted({ pairing: pairing(['the link names a loopback address a phone cannot reach']), now }))
        .expect(Locator.attr('id', 'pair-phone-error'))
        .toBeAbsent()
        .expect(Locator.text('the link names a loopback address a phone cannot reach'))
        .toExist()
    }),
  )
})
