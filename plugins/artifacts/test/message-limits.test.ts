import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, withInvocation } from '@maocode/kernel'
import { type ModelRequest, modelsInvoke, scriptedModels } from '@maocode/models'
import type { UserAttachment } from '@maocode/models/contracts'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import type { Prompt } from 'effect/ai'
import { Base64 } from 'effect/encoding'
import { artifactsPut } from '../src/contracts.ts'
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

const run = (kernel: KernelShape, request: ModelRequest) => Stream.runCollect(kernel.stream(modelsInvoke, request))

/** What the provider was given in user turns: each file part as `file`, each text part as itself. */
const userParts = (prompt: Prompt.Prompt) =>
  prompt.content.flatMap(message => (message.role === 'user' ? message.content.map(part => (part.type === 'text' ? part.text : 'file')) : []))

const visionKernel = (prompts: Array<Prompt.Prompt>) =>
  Effect.gen(function* () {
    const dir = yield* scratch
    return yield* artifactsKernel({
      scratch: dir,
      providers: [scriptedModels({ turns: [{ text: ['seen'] }], repeat: true, vision: true, onPrompt: prompt => prompts.push(prompt) })],
    })
  })

/** Stores `count` distinct screenshots and returns them as the references a user message carries. */
const storedShots = (kernel: KernelShape, count: number, prefix: string) =>
  Effect.forEach(distinctPngs(count), (base64, index) =>
    kernel
      .invoke(artifactsPut, { base64: base64, name: `${prefix}-${index + 1}.png` })
      .pipe(Effect.map((artifact): UserAttachment => ({ _tag: 'Ref', uri: artifact.uri, mediaType: artifact.mediaType, name: `${prefix}-${index + 1}.png` }))),
  )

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

  it.live('every screenshot of the newest message reaches the model; older ones are described with how to see them', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const earlier = yield* storedShots(kernel, 10, 'earlier')
      const newest = yield* storedShots(kernel, 30, 'newest')
      yield* run(kernel, {
        model: 'scripted/default',
        messages: [
          { role: 'user', content: 'first', attachments: earlier },
          { role: 'assistant', content: [{ _tag: 'Text', text: 'ok' }] },
          { role: 'user', content: 'second', attachments: newest },
        ],
      })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.filter(part => part === 'file').length, 30)
      assert.notInclude(parts.join('\n'), 'newest-', 'no screenshot of the newest message is held back')
      assert.match(parts[0] ?? '', /earlier-1\.png .*artifacts\.get/)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('past the provider cap of 100 images, each held-back screenshot is named to the agent with how to view it', () =>
    Effect.gen(function* () {
      const prompts: Array<Prompt.Prompt> = []
      const kernel = yield* visionKernel(prompts)
      const newest = yield* storedShots(kernel, 101, 'shot')
      yield* run(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'look', attachments: newest }] })
      const parts = userParts(prompts[0]!)
      assert.strictEqual(parts.filter(part => part === 'file').length, 100)
      assert.match(parts[0] ?? '', /shot-1\.png .*not sent with this request.*artifacts\.get/)
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
