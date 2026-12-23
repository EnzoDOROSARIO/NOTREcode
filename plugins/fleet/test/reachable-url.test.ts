import { assert, describe, it } from '@effect/vitest'
import { reachableUrl } from '../src/reachable-url.ts'

const at = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal })

describe('the address another machine dials', () => {
  it('replaces a wildcard listener by the tailnet address, else by the first network address', () => {
    const home = [at('127.0.0.1', true), at('169.254.10.2'), at('192.168.1.12')]
    assert.strictEqual(reachableUrl('ws://0.0.0.0:7350', [...home, at('100.64.0.7')]), 'ws://100.64.0.7:7350')
    assert.strictEqual(reachableUrl('ws://[::]:7350', home), 'ws://192.168.1.12:7350')
    assert.strictEqual(reachableUrl('ws://0.0.0.0:7350', [...home, at('100.200.0.7')]), 'ws://192.168.1.12:7350')
  })

  it('keeps an address someone chose, and a wildcard when the machine has no network', () => {
    assert.strictEqual(reachableUrl('ws://192.168.1.12:7350', [at('100.64.0.7')]), 'ws://192.168.1.12:7350')
    assert.strictEqual(reachableUrl('ws://127.0.0.1:7350', [at('100.64.0.7')]), 'ws://127.0.0.1:7350')
    assert.strictEqual(reachableUrl('ws://0.0.0.0:7350', [at('127.0.0.1', true)]), 'ws://0.0.0.0:7350')
  })
})
