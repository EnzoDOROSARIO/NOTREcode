import { assert, describe, it } from '@effect/vitest'
import { ImageHandles } from '../src/web/shell/thread/attachment-io.ts'

/** A read handle's address says when it expires (`?token=<expiresAt>.<signature>`): past it, a fresh read replaces it. */
describe('a picture address past its read handle', () => {
  const address = (expiresAt: number) => `http://127.0.0.1:7340/artifacts/sha256%3Aab?token=${String(expiresAt)}.95b8545e`

  it('is expired once its token time passed, and not before', () => {
    assert.isTrue(ImageHandles.expired({ src: address(1000), now: 1000 }))
    assert.isFalse(ImageHandles.expired({ src: address(2000), now: 1000 }))
  })

  it('never calls a data URL or an address without a token expired, so a broken one is not read in a loop', () => {
    assert.isFalse(ImageHandles.expired({ src: 'data:image/png;base64,AA==', now: 9e15 }))
    assert.isFalse(ImageHandles.expired({ src: 'https://example.com/a.png', now: 9e15 }))
  })
})
