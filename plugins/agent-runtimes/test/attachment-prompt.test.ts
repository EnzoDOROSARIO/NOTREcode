import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@maocode/threads/contracts'
import { ExternalThreadHistory } from '../src/history.ts'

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

/** An official CLI (Claude Code, Codex…) reads the thread as text: an attachment it cannot receive is named to it, never dropped. */
describe('attachments in an external runtime prompt', () => {
  it('names each attachment the runtime does not receive, with its uri', () => {
    const messages = [person(1, [{ _tag: 'Text', text: 'what is wrong here?' }, screenshot])]
    const prompt = ExternalThreadHistory.promptOf(messages, { after: 0, through: 1, agent: 'claude' })
    assert.include(prompt, 'what is wrong here?')
    assert.match(prompt, /\[attachment shot\.png \(image\/png, 320 KB\), artifact:sha256:a{64}: .*not passed to this runtime/)
  })

  it('a message of screenshots only is input the runtime answers', () => {
    const messages = [person(1, [screenshot])]
    assert.strictEqual(ExternalThreadHistory.pendingThrough(messages, { after: 0, agent: 'claude' }), 1)
  })
})
