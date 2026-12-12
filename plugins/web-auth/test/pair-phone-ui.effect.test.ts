import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { pairPhoneLauncher, pairPhonePanel } from '../src/ui-metadata.ts'
import { MintPairing, PairPhoneMessage, PairPhoneNoDeps } from '../src/ui/pair-phone.ts'
import { Configure, Mint, PairPhonePopoverNoDeps, PairPopoverMessage } from '../src/ui/pair-phone-popover.ts'
import { IslandEvents } from '@notrecode/web-plugin'
import { Popover, PopoverEvents } from '@effect/ui-kit'
import { encodeQr } from '@notrecode/web-plugin/qr-encode'

const opened = PopoverEvents.RequestedOpen({ triggerId: 'pair-phone', reason: 'trigger-press' })
const closed = PopoverEvents.RequestedClose({ reason: 'outside-press' })

/**
 * Pair a phone (owner round 9, DSH's sidebar QR): the rail foot's QR opens the panel, and only a person's press mints the
 * one-time sign-in link (`web.login`) it draws as a QR code.
 */

const now = 1_764_800_000_000

const pairing = (warnings: ReadonlyArray<string> = []) => ({
  link: 'http://192.168.1.44:7340/#login=abc',
  qr: encodeQr('http://192.168.1.44:7340/#login=abc'),
  expiresAt: now + 10 * 60_000,
  warnings: [...warnings],
})

describe('Pair a phone', () => {
  it('the rail foot item is the popover island, right before Settings; the panel stays for a tab', () => {
    assert.deepStrictEqual(pairPhoneLauncher.source, { _tag: 'Island', module: '@notrecode/web-auth/ui/pair-phone-popover' })
    assert.strictEqual(pairPhoneLauncher.slot, 'shell.rail-foot')
    assert.isTrue(pairPhoneLauncher.rank > 500 && pairPhoneLauncher.rank < 600, 'after the theme switch (500), before Settings (600)')
    assert.strictEqual(pairPhonePanel.source.module, '@notrecode/web-auth/ui/pair-phone')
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
        .toHaveAttribute('data-qr-modules', String(pairing().qr.modules))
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

  // Owner round 35 #2: the QR opens a popover with the code drawn inline, not a panel (dshfiles' PairingQrButton): each
  // open mints one code, closing forgets it, and the panel is one press away.
  it.effect('scene: the rail QR opens a popover that mints a code per open, draws it inline and forgets it on close', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairPhonePopoverNoDeps, {})
      s.resolve(Configure, PairPopoverMessage.Configured({ compact: true }))
      s.expect(Locator.attr('data-pair-phone', 'popover')).toBeAbsent()
      s.childEmit(Popover, 'pair-phone', opened).expectExact(Mint.make())
      s.expect(Locator.text('Making a pairing code\u2026')).toExist()
      s.resolve(Mint, PairPopoverMessage.Minted({ pairing: pairing(), now }))
      s.expect(Locator.attr('data-pair-phone', 'qr')).toHaveAttribute('data-qr-modules', String(pairing().qr.modules))
      s.expect(Locator.text("Scan it once with the phone's camera. It expires in 10 min.")).toExist()
      s.childEmit(Popover, 'pair-phone', closed)
      s.expect(Locator.attr('data-pair-phone', 'qr')).toBeAbsent()
      s.childEmit(Popover, 'pair-phone', opened).expectExact(Mint.make())
      s.resolve(Mint, PairPopoverMessage.Failed({ message: 'web.login is not exposed to this page.' }))
      s.expect(Locator.attr('data-pair-phone', 'error')).toHaveText('web.login is not exposed to this page.')
      s.click(Locator.attr('data-pair-phone', 'retry'))
      s.resolve(Mint, PairPopoverMessage.Minted({ pairing: pairing(), now }))
      s.click(Locator.attr('data-pair-phone', 'tab')).emitted(IslandEvents.OpenPanel({ kind: 'pair-phone', params: {} }))
    }),
  )

  it.effect('scene: says what the link needs and why minting failed, with the operation’s own words', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairPhoneNoDeps, {})
      s.click(HtmlLocator.role('button', { name: 'Show a pairing code' }))
        .resolve(MintPairing, PairPhoneMessage.Failed({ message: 'web.login is not exposed to this page: run `notre serve` as the owner.' }))
        .expect(Locator.attr('id', 'pair-phone-error'))
        .toHaveText('web.login is not exposed to this page: run `notre serve` as the owner.')
        .click(HtmlLocator.role('button', { name: 'Show a pairing code' }))
        .resolve(MintPairing, PairPhoneMessage.Minted({ pairing: pairing(['the link names a loopback address a phone cannot reach']), now }))
        .expect(Locator.attr('id', 'pair-phone-error'))
        .toBeAbsent()
        .expect(Locator.text('the link names a loopback address a phone cannot reach'))
        .toExist()
    }),
  )
})
