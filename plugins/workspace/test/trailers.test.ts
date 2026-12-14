import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { withTrailers } from '../src/trailers.ts'
import { services, workspaceKernel } from './harness.ts'

const thread = { key: 'Notrecode-Thread', value: 'notre://k/thread/t' }

describe('withTrailers', () => {
  it('appends a Git-style block after a blank line', () => {
    assert.strictEqual(withTrailers({ message: 'feat: thread work', trailers: [thread] }), 'feat: thread work\n\nNotrecode-Thread: notre://k/thread/t')
  })

  it('is idempotent: applying the same trailers twice is the same text', () => {
    const once = withTrailers({ message: 'feat: thread work', trailers: [thread] })
    assert.strictEqual(withTrailers({ message: once, trailers: [thread] }), once)
  })

  it('replaces an existing key, whatever its case, and keeps the body and other trailers', () => {
    const message = 'feat: thread work\n\nReviewed-by: alice\nnotrecode-thread: notre://old'
    const once = withTrailers({ message, trailers: [thread] })
    assert.strictEqual(once, 'feat: thread work\n\nReviewed-by: alice\nNotrecode-Thread: notre://k/thread/t')
    assert.strictEqual(withTrailers({ message: once, trailers: [thread] }), once)
  })

  it('collapses duplicate lines of the same key to one', () => {
    const message = 'feat: thread work\n\nNotrecode-Thread: a\nNotrecode-Thread: b'
    const once = withTrailers({ message, trailers: [thread] })
    assert.strictEqual(once, 'feat: thread work\n\nNotrecode-Thread: notre://k/thread/t')
    assert.strictEqual(withTrailers({ message: once, trailers: [thread] }), once)
  })

  it('keeps a body line that only looks like a trailer when no blank line separates it', () => {
    assert.strictEqual(
      withTrailers({ message: 'fix: Notrecode-Thread: is a word here', trailers: [thread] }),
      'fix: Notrecode-Thread: is a word here\n\nNotrecode-Thread: notre://k/thread/t',
    )
  })

  it('renders a block-only message and keeps it stable', () => {
    const once = withTrailers({ message: '', trailers: [thread] })
    assert.strictEqual(once, 'Notrecode-Thread: notre://k/thread/t')
    assert.strictEqual(withTrailers({ message: once, trailers: [thread] }), once)
  })

  it('leaves the message untouched without trailers', () => {
    assert.strictEqual(withTrailers({ message: 'feat: thread work\n', trailers: [] }), 'feat: thread work\n')
  })
})

describe('trailer input', () => {
  it.live('a malformed trailer key is refused with a hint', () =>
    Effect.gen(function* () {
      const kernel = yield* workspaceKernel()
      const refused = yield* Effect.flip(
        kernel.invokeEncoded('workspaces.snapshot', { thread: 't1', message: 'thread work', trailers: [{ key: 'Notrecode Thread', value: 'v' }] }),
      )
      assert.strictEqual(refused._tag, 'InvalidInput')
      if (refused._tag === 'InvalidInput') {
        assert.include(refused.message, 'trailer key')
        assert.include(refused.hint, 'input Schema')
      }
    }).pipe(Effect.provide(services)),
  )

  it.live('a key that starts with a digit or a value with a line break is refused', () =>
    Effect.gen(function* () {
      const kernel = yield* workspaceKernel()
      const digit = yield* Effect.flip(kernel.invokeEncoded('workspaces.integrate', { thread: 't1', trailers: [{ key: '1-Notrecode', value: 'v' }] }))
      assert.strictEqual(digit._tag, 'InvalidInput')
      const lineBreak = yield* Effect.flip(
        kernel.invokeEncoded('workspaces.snapshot', { thread: 't1', message: 'm', trailers: [{ key: 'Notrecode-Thread', value: 'a\nb' }] }),
      )
      assert.strictEqual(lineBreak._tag, 'InvalidInput')
    }).pipe(Effect.provide(services)),
  )

  it.live('bounded: an over-long value and more than 16 trailers are refused', () =>
    Effect.gen(function* () {
      const kernel = yield* workspaceKernel()
      const long = yield* Effect.flip(
        kernel.invokeEncoded('workspaces.snapshot', {
          thread: 't1',
          message: 'm',
          trailers: [{ key: 'Notrecode-Thread', value: 'x'.repeat(1_001) }],
        }),
      )
      assert.strictEqual(long._tag, 'InvalidInput')
      const many = yield* Effect.flip(
        kernel.invokeEncoded('workspaces.snapshot', {
          thread: 't1',
          message: 'm',
          trailers: Array.from({ length: 17 }, (_, index) => ({ key: `Trailer-${index}`, value: 'v' })),
        }),
      )
      assert.strictEqual(many._tag, 'InvalidInput')
    }).pipe(Effect.provide(services)),
  )
})
