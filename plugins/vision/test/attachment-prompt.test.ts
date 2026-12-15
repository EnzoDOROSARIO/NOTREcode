import { assert, describe, it } from '@effect/vitest'
import { ExternalThreadHistory } from '@notrecode/agent-runtimes/history'
import type { Message } from '@notrecode/threads/contracts'

const person = (seq: number, parts: Message['parts']): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  author: { kind: 'human', id: 'owner', installation: null },
  parts,
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: 0,
})

const screenshot = {
  _tag: 'AttachmentRef',
  uri: `artifact:sha256:${'a'.repeat(64)}`,
  mediaType: 'image/png',
  name: 'shot.png',
  size: 320 * 1024,
} as const

describe('attachments in an external runtime prompt', () => {
  it('points a blind runtime at vision_look for an image, with the uri to pass', () => {
    const prompt = ExternalThreadHistory.promptOf([person(1, [screenshot])], { after: 0, through: 1, agent: 'opencode' })
    assert.include(prompt, `call it with image "artifact:sha256:${'a'.repeat(64)}"`)
  })
})
