import { assert, describe, it } from '@effect/vitest'
import { onThisMachine } from '../src/same-machine.ts'

/**
 * `onThisMachine`: one rule for "the page runs on this machine", read by the transport for the live session and by the
 * bar's Open in <app> through `terminal.apps`, so a button is drawn exactly where the call would be accepted. The machine
 * here holds one Wi-Fi address and the tailnet name the OS reports.
 */
const machine = { addresses: ['192.168.1.5', '100.64.0.3', 'fe80::1'], hostname: 'box.tailnet.ts.net' }

const here = (options: { readonly peer: string | undefined; readonly headers?: Readonly<Record<string, string>> }) =>
  onThisMachine({ peer: options.peer, headers: options.headers ?? {} }, machine)

describe('onThisMachine', () => {
  it('takes a loopback peer on localhost as this machine', () => {
    assert.isTrue(here({ peer: '127.0.0.1', headers: { host: 'localhost:7340' } }))
    assert.isTrue(here({ peer: '::1', headers: { host: '127.0.0.1:7340' } }))
  })

  it('takes the machine’s own network address, typed here, as this machine', () => {
    assert.isTrue(here({ peer: '192.168.1.5', headers: { host: '192.168.1.5:7340' } }))
    assert.isTrue(here({ peer: '127.0.0.1', headers: { host: '192.168.1.5:7340' } }))
  })

  it('takes the machine’s own tailnet name, proxied from here, as this machine', () => {
    assert.isTrue(here({ peer: '127.0.0.1', headers: { 'x-forwarded-for': '127.0.0.1', host: 'box.tailnet.ts.net' } }))
  })

  it('refuses the same tailnet name reached from a phone, and a proxy that forwards the phone', () => {
    assert.isFalse(here({ peer: '100.64.0.9', headers: { host: 'box.tailnet.ts.net' } }))
    assert.isFalse(here({ peer: '127.0.0.1', headers: { 'x-forwarded-for': '100.64.0.9', host: 'box.tailnet.ts.net' } }))
    assert.isFalse(here({ peer: '127.0.0.1', headers: { 'tailscale-funnel-request': '1', host: 'box.tailnet.ts.net' } }))
  })

  it('says nothing is this machine without a peer: a relay channel or an in-memory pipe', () => {
    assert.isFalse(here({ peer: undefined, headers: { host: 'localhost:7340' } }))
  })
})
