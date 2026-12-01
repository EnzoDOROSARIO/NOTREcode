import { assert, describe, it } from '@effect/vitest'
import type { LanguageGrant } from '../src/protocol.ts'
import { bubblewrapPrefix } from '../src/sandbox.ts'

const noGrant: LanguageGrant = { read: [], write: [], childProcess: false, net: false, secrets: [], operations: [] }

const expected = ['/usr/bin/bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--bind', '/w', '/w', '--unshare-net', '--die-with-parent', '--']

describe('bubblewrapPrefix', () => {
  it('gives a read-only root, binds each granted path read-write, and takes the network away', () => {
    assert.deepStrictEqual([...bubblewrapPrefix({ binary: '/usr/bin/bwrap', grant: { ...noGrant, write: ['/w'] } })], expected)
  })

  it('leaves the network to a grant that names it, and binds nothing it was not given', () => {
    const prefix = bubblewrapPrefix({ binary: '/usr/bin/bwrap', grant: { ...noGrant, net: true } })
    assert.notInclude([...prefix], '--unshare-net')
    assert.notInclude([...prefix], '--bind')
    // No `--tmpfs /tmp`: a plugin root or a granted path may live there, and a tmpfs would hide it.
    assert.notInclude([...prefix], '--tmpfs')
  })
})
