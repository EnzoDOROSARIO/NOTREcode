import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { alice, artifactsKernel, pngBytes, scratch } from './harness.ts'

/** `count` distinct PNGs: the same pixel with a different trailing byte, so content addressing keeps them apart. */
const distinctPngs = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const bytes = pngBytes()
    const padded = new Uint8Array(bytes.length + 1)
    padded.set(bytes)
    padded[bytes.length] = index
    return Base64.encode(padded)
  })

const decodeMessage = Schema.decodeUnknownSync(messagesSend.output)

describe('what one message may carry', () => {
  it.live('a message with 30 screenshots is accepted and keeps all 30', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({ scratch: dir })
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Thirty screenshots' })
      const attachments = distinctPngs(30).map((base64, index) => ({ base64, name: `shot-${index + 1}.png` }))
      const sent = decodeMessage(yield* kernel.invokeEncoded('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'look' }], attachments }))
      assert.strictEqual(sent.parts.filter(part => part._tag === 'AttachmentRef').length, 30)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
