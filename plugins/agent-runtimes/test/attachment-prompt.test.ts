import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { claudeCodeProtocol, codexProtocol } from '../src/protocols.ts'
import { opencodeProtocol } from '../src/protocol-opencode.ts'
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

  it('points a blind runtime at vision_look for an image, with the uri to pass', () => {
    const prompt = ExternalThreadHistory.promptOf([person(1, [screenshot])], { after: 0, through: 1, agent: 'opencode' })
    assert.include(prompt, `call it with image "artifact:sha256:${'a'.repeat(64)}"`)
  })

  it('a picture the runtime receives is only named, and a file that is not a picture still says it was not passed', () => {
    const notes = { _tag: 'AttachmentRef', uri: `artifact:sha256:${'b'.repeat(64)}`, mediaType: 'application/pdf', name: 'notes.pdf' } as const
    const messages = [person(1, [screenshot, notes])]
    const range = { after: 0, through: 1, agent: 'claude' }
    const prompt = ExternalThreadHistory.promptOf(messages, { ...range, images: true })
    assert.include(prompt, '[image shot.png (image/png, 320 KB): attached to this message]')
    assert.match(prompt, /\[attachment notes\.pdf \(application\/pdf\), artifact:sha256:b{64}: .*not passed to this runtime/)
    assert.deepStrictEqual(ExternalThreadHistory.imagesOf(messages, range), [screenshot])
  })

  it('each CLI takes the pictures its own way: stream-json image blocks, --image=<file> per picture, --file per picture', () => {
    const images = [
      { path: '/w/.tmp/notrecode-images/r1/1-shot.png', mediaType: 'image/png', base64: 'iVBO' },
      { path: '/w/.tmp/notrecode-images/r1/2-b.jpg', mediaType: 'image/jpeg', base64: '/9j/' },
    ]
    const line = JSON.parse(claudeCodeProtocol.stdin('look', images) ?? '')
    assert.deepStrictEqual(line.message.content, [
      { type: 'text', text: 'look' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBO' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/' } },
    ])
    // `-i` takes several values, so a bare `-i <file>` would swallow the prompt that follows it.
    assert.deepStrictEqual(codexProtocol.args({ prompt: 'look', sessionId: 's1', fullAccess: false, images }).slice(-4), [
      's1',
      '--image=/w/.tmp/notrecode-images/r1/1-shot.png',
      '--image=/w/.tmp/notrecode-images/r1/2-b.jpg',
      'look',
    ])
    assert.deepStrictEqual(opencodeProtocol.args({ prompt: 'look', sessionId: null, fullAccess: false, images }).slice(-4), [
      '--file',
      '/w/.tmp/notrecode-images/r1/1-shot.png',
      '--file',
      '/w/.tmp/notrecode-images/r1/2-b.jpg',
    ])
  })

  it('a message of screenshots only is input the runtime answers', () => {
    const messages = [person(1, [screenshot])]
    assert.strictEqual(ExternalThreadHistory.pendingThrough(messages, { after: 0, agent: 'claude' }), 1)
  })
})
