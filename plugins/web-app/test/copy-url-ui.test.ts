import { assert, describe, it } from '@effect/vitest'
import { copyUrlCommand, copyUrlLauncher } from '../src/ui-metadata.ts'

describe('Copy the maocode URL', () => {
  it('the rail foot link (DSH’s Copy URL for agents) runs a person’s copy of runtime.info’s server.url, right before the QR', () => {
    assert.deepStrictEqual(copyUrlLauncher.source, { _tag: 'Command', command: copyUrlCommand.id, input: {} })
    assert.strictEqual(copyUrlLauncher.slot, 'shell.rail-foot')
    assert.strictEqual(copyUrlLauncher.icon, 'link')
    assert.isTrue(copyUrlLauncher.rank < 550, 'the link sits before the QR (web-auth’s Pair a phone, rank 550), as in DSH')
    assert.deepStrictEqual(copyUrlCommand.run, { _tag: 'Copy', operation: 'runtime.info', input: {}, field: 'server.url' })
    assert.strictEqual(copyUrlCommand.authority, 'human')
  })
})
