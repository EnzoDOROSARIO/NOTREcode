import { assert, describe, it } from '@effect/vitest'
import { nodeHost } from '../src/node.ts'

/** The first Node whose own `fetch` drops the refused mark (undici 7.30.2, nodejs/undici #6076). */
const fixedIn = '24.22.3'
const running = nodeHost.nodeVersion ?? '0'

describe('surviveConnectReset', () => {
  // Only macOS refuses the mark, so a Linux host that already runs a fixed Node says nothing about the Macs.
  it.skipIf(nodeHost.platform !== 'darwin')('is still needed: this Mac runs a Node without the fix', () => {
    assert.isBelow(
      running.localeCompare(fixedIn, 'en', { numeric: true }),
      0,
      `Node ${running} carries the fix (${fixedIn} or newer). Once every Mac runs it, delete packages/host/src/connect-reset.ts, its callers and its tests (worklist ^n24t5s5k)`,
    )
  })
})
