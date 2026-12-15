// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { PairMessage, PairNoDeps, PairThisDevice } from '../src/web/pair-page.ts'

/**
 * The name a person submits is the name the page keeps: it is captured on `Submitted`, the field is locked while
 * `PairThisDevice` is out, and success draws from what was sent rather than from the live field. A refusal hands the
 * field back, and the retry captures whatever the person typed instead.
 *
 * The page's other behavior (the link's facts, the empty name, the match code, opening the app) is `pair-page.effect.test.ts`.
 */

const link = {
  relay: 'wss://relay.example',
  rendezvous: 'rv-1',
  installation: 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK',
  pairing: 'p-1',
  secret: 's-1',
}

const page = Locator.attr('id', 'pair')
const name = Locator.attr('id', 'pair-name')
const submit = Locator.attr('id', 'pair-submit')

describe('the pairing page keeps the name it was given', () => {
  it.effect('a late edit while the handshake is out changes neither the field nor the name it reports', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairNoDeps, link)
      s.type(name, 'Pixel')
      s.click(submit)
      s.expectExact(PairThisDevice.make({ link, name: 'Pixel' }))
      s.expect(page).toHaveAttribute('data-phase', 'pairing')
      s.expect(name).toBeDisabled()
      s.expect(name).toHaveValue('Pixel')
      // The host still delivers an input event to a disabled field (a synthetic dispatch, an autofill, a stale frame);
      // the page must not let it rename the device that is already being paired.
      s.type(name, 'Sneaky')
      s.expect(name).toHaveValue('Pixel')
      s.resolve(PairThisDevice, PairMessage.Paired({ deviceId: 'dev-1', sas: 'AB12-CD34' }))
      s.expect(page).toHaveAttribute('data-phase', 'paired')
      s.expect(Locator.attr('id', 'pair-status')).toHaveText('Paired as Pixel.')
      s.expect(name).toBeAbsent()
    }),
  )

  it.effect('the submitted name is the trimmed one the command carried', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairNoDeps, link)
      s.type(name, '  Pixel 9  ')
      s.submit(Locator.tag('form'))
      s.expectExact(PairThisDevice.make({ link, name: 'Pixel 9' }))
      s.resolve(PairThisDevice, PairMessage.Paired({ deviceId: 'dev-1', sas: 'AB12-CD34' }))
      s.expect(Locator.attr('id', 'pair-status')).toHaveText('Paired as Pixel 9.')
    }),
  )

  it.effect('a refusal hands the field back, and the retry shows the name it carried', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairNoDeps, link)
      s.type(name, 'Pixel')
      s.click(submit)
      s.expectExact(PairThisDevice.make({ link, name: 'Pixel' }))
      s.resolve(PairThisDevice, PairMessage.Failed({ message: 'the relay refused the pairing — Run `notre pair` for a fresh link.' }))
      s.expect(page).toHaveAttribute('data-phase', 'failed')
      s.expect(name).toBeDisabled(false)
      s.expect(submit).toBeDisabled(false)
      s.type(name, 'Pocket')
      s.expect(name).toHaveValue('Pocket')
      s.click(submit)
      s.expectExact(PairThisDevice.make({ link, name: 'Pocket' }))
      s.expect(name).toBeDisabled()
      s.resolve(PairThisDevice, PairMessage.Paired({ deviceId: 'dev-1', sas: 'AB12-CD34' }))
      s.expect(Locator.attr('id', 'pair-status')).toHaveText('Paired as Pocket.')
    }),
  )

  it.effect('the ready field is editable and carries the default name', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PairNoDeps, link)
      s.expect(name).toBeDisabled(false)
      s.expect(name).toHaveValue('Phone')
      s.type(name, 'Desk')
      s.expect(name).toHaveValue('Desk')
      s.submit(Locator.tag('form'))
      s.expectExact(PairThisDevice.make({ link, name: 'Desk' }))
      s.resolve(PairThisDevice, PairMessage.Failed({ message: 'offline' }))
    }),
  )
})
