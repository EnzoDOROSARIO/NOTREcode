import { assert, describe, it } from '@effect/vitest'
import { BootFlags } from '../src/web/url-state.ts'

describe('BootFlags: the boot path a link asks for, read through the URL-state vocabulary', () => {
  it('reads each flag, bare or with a value', () => {
    assert.deepStrictEqual(BootFlags.read(''), { replay: undefined, gallery: false, relay: false, setup: false })
    assert.deepStrictEqual(BootFlags.read('?replay'), { replay: '', gallery: false, relay: false, setup: false })
    assert.strictEqual(BootFlags.read('?replay=https%3A%2F%2Fexample.test%2Frun.json').replay, 'https://example.test/run.json')
    assert.isTrue(BootFlags.read('?gallery').gallery)
    assert.isTrue(BootFlags.read('?relay=1').relay)
    assert.isTrue(BootFlags.read('?thread=t1&setup').setup)
  })
})
