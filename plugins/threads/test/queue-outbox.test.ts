// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { type QueueEntry, QueueOutbox } from '../src/ui/queue-outbox.ts'

/** A pressed message stays in the browser until the server is known to hold it (owner 2026-12-24). */

const picture = { name: 'shot.png', mediaType: 'image/png', size: 70, dataUrl: 'data:image/png;base64,AAAA', imageRef: '@Image1' }

const pressed = (id: string, at: number, files: QueueEntry['files'] = []): QueueEntry => ({
  id,
  text: `message ${id}`,
  files,
  place: null,
  annotations: ['a1'],
  person: 'sam',
  at,
  state: 'sending',
  uploading: null,
  kept: false,
  held: '',
  lost: 0,
})

/** Chrome's 5 MB of storage per site; happy-dom has no limit of its own. */
const withRoom = (run: () => void) => {
  const whole = globalThis.localStorage
  const limited = {
    get length() {
      return whole.length
    },
    key: (index: number) => whole.key(index),
    getItem: (name: string) => whole.getItem(name),
    removeItem: (name: string) => whole.removeItem(name),
    setItem: (name: string, value: string) => {
      if (value.length > 5_000_000) throw new DOMException('no room left', 'QuotaExceededError')
      whole.setItem(name, value)
    },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: limited })
  try {
    run()
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: whole })
  }
}

describe('the messages this browser keeps until the server confirmed them', () => {
  beforeEach(() => globalThis.localStorage.clear())

  it('a pressed message with its picture is back after a reload, in order and for its own thread only', () => {
    const entries = [pressed('p1', 1, [picture]), pressed('p2', 2)]
    const kept = QueueOutbox.keep('t1', [], entries)
    assert.deepStrictEqual(
      kept.map(entry => [entry.kept, entry.lost]),
      [
        [true, 0],
        [true, 0],
      ],
    )
    assert.deepStrictEqual(
      QueueOutbox.read('t1'),
      entries.map(entry => ({ ...entry, state: 'checking', kept: true })),
    )
    assert.deepStrictEqual(QueueOutbox.read('t2'), [])
    QueueOutbox.keep('t1', kept, kept.slice(1))
    assert.deepStrictEqual(
      QueueOutbox.read('t1').map(entry => entry.id),
      ['p2'],
      'one the server holds is let go',
    )
  })

  it('a picture this browser has no room for leaves the words kept, and the entry says how many are missing', () =>
    withRoom(() => {
      const huge = { ...picture, dataUrl: `data:image/png;base64,${'A'.repeat(12_000_000)}` }
      const [entry] = QueueOutbox.keep('t1', [], [pressed('p1', 1, [huge])])
      assert.deepInclude(entry, { kept: true, lost: 1 })
      assert.deepStrictEqual(entry?.files, [huge], 'the page itself still has the picture to send')
      assert.deepStrictEqual(
        QueueOutbox.read('t1').map(({ text, files, lost }) => ({ text, files, lost })),
        [{ text: 'message p1', files: [], lost: 1 }],
      )
    }))

  it('a second tab asks about a message the first one pressed, and again once the first let go of it', () => {
    const first = QueueOutbox.keep('t1', [], [pressed('p1', 1)])
    const second = QueueOutbox.merged('t1', [])
    assert.deepStrictEqual(
      second.map(entry => [entry.id, entry.state]),
      [['p1', 'checking']],
    )
    assert.strictEqual(QueueOutbox.merged('t1', second), second, 'nothing new changes nothing')
    QueueOutbox.keep('t1', first, [])
    assert.deepInclude(QueueOutbox.merged('t1', second)[0], { state: 'checking', kept: false })
  })
})
