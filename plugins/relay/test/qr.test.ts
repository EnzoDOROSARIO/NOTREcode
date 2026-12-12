import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import * as jsqr from 'jsqr'
import { PairingLinks, parseRelayUrl, relayUrlOf } from '../src/link.ts'
import { qrModules, terminalQr } from '../src/qr.ts'

const link = PairingLinks.format('https://app.notrecode.test/', {
  relay: 'wss://relay.notrecode.test',
  rendezvous: 'Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4',
  installation: 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK',
  pairing: 'p_AAECAwQFBgcICQoL',
  secret: 'q2hKt8Kq3nV1dWYb0-3x6l4Q4c8yZy1t8w9zA6Q2bXk',
})

/** Renders the module matrix as RGBA pixels and decodes it with jsQR: the code a phone camera reads is the link. */
const decode = (modules: ReadonlyArray<ReadonlyArray<boolean>>) => {
  const scale = 4
  const size = modules.length * scale
  const pixels = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dark = modules[Math.floor(y / scale)]?.[Math.floor(x / scale)] === true
      pixels.fill(dark ? 0 : 255, (y * size + x) * 4, (y * size + x) * 4 + 3)
      pixels[(y * size + x) * 4 + 3] = 255
    }
  // jsqr is CommonJS with an `export default` typing: under Node ESM the function sits one `default` deeper.
  return jsqr.default.default(pixels, size, size)?.data
}

describe('pairing link and QR', () => {
  it('round-trips every link field through the fragment', () => {
    const parsed = PairingLinks.parse(link)
    assert.isTrue(Option.isSome(parsed))
    assert.strictEqual(Option.getOrThrow(parsed).secret, 'q2hKt8Kq3nV1dWYb0-3x6l4Q4c8yZy1t8w9zA6Q2bXk')
    assert.isTrue(link.startsWith('https://app.notrecode.test/#relay='), 'link fields live in the fragment, which never reaches the web server')
    assert.isTrue(Option.isNone(PairingLinks.parse('https://app.notrecode.test/#relay=x&rv=y')))
  })

  it('encodes the link as a QR code a scanner reads back exactly', () => {
    assert.strictEqual(decode(qrModules(link)), link)
    const rendered = terminalQr(link).split('\n')
    assert.isAbove(rendered.length, 20)
    assert.isTrue(rendered.every(row => row.length === rendered[0]?.length))
  })

  it('maps relay transport URLs both ways', () => {
    const url = relayUrlOf({ relay: 'wss://relay.notrecode.test/', rendezvous: 'abcdefghijklmnop', installation: 'did:key:z6Mk1' })
    assert.strictEqual(url, 'relays://relay.notrecode.test/v1/rendezvous/abcdefghijklmnop?installation=did%3Akey%3Az6Mk1')
    assert.deepStrictEqual(parseRelayUrl(url), {
      socketUrl: 'wss://relay.notrecode.test/v1/rendezvous/abcdefghijklmnop?role=client',
      rendezvous: 'abcdefghijklmnop',
      installation: 'did:key:z6Mk1',
    })
    assert.isUndefined(parseRelayUrl('ws://relay.notrecode.test/v1/rendezvous/abcdefghijklmnop'))
  })
})
