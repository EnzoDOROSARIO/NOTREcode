import { assert, describe, it } from '@effect/vitest'
import type { Message, Thread } from '@maocode/threads/contracts'
import type { EditorKey } from '../src/line-editor.ts'
import { pickerAge, pickerPreview, type PickerRow, threadPicker } from '../src/thread-picker.ts'

/** A thread as `threads.list` hands it over: only what the picker reads is meaningful. */
const thread = (id: string, title: string, updatedAt: number): Thread => ({
  id,
  title,
  project: '/tmp/project',
  createdBy: { id: 'human:me', kind: 'human', installation: null },
  createdAt: updatedAt - 60_000,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const message = (text: string): Message => ({
  id: 'message',
  thread: 'thread',
  seq: 1,
  parts: [{ _tag: 'Text', text }],
  author: { id: 'human:me', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: 'correlation',
  at: 0,
})

const key = (pressed: Partial<EditorKey>): EditorKey => ({ input: undefined, name: '', ctrl: false, meta: false, ...pressed })

const now = 10 * 3_600_000

const rows: ReadonlyArray<PickerRow> = [
  { thread: thread('aaaaaaaa-1', 'newest thread', now - 60_000), preview: pickerPreview(message('new question')) },
  { thread: thread('bbbbbbbb-2', 'older thread', now - 3 * 3_600_000), preview: pickerPreview(message('older question')) },
  { thread: thread('cccccccc-3', 'oldest thread', now - 2 * 86_400_000), preview: null },
]

describe('resume picker', () => {
  it('prints the title, the age and the last message of every recent thread', () => {
    const lines = threadPicker.lines({ state: threadPicker.start(rows), now, project: '/tmp/project' })
    const text = lines.join('\n')
    assert.include(text, 'resume a thread in /tmp/project')
    assert.include(text, 'newest thread')
    assert.include(text, 'new question')
    assert.include(text, 'older thread')
    assert.include(text, 'older question')
    assert.include(text, 'oldest thread')
    assert.include(text, '(no messages)')
    assert.include(text, '1m')
    assert.include(text, '3h')
    assert.include(text, '2d')
    assert.isTrue(lines[1]?.startsWith('> 1.'), 'the first row is selected')
    assert.isTrue(lines[3]?.startsWith('  2.'), 'the others are not')
    assert.include(text, 'Enter resumes')
  })

  it('leads with the thread whose run still goes, words its state, then the rest by recency', () => {
    // The oldest thread holds a run waiting on something; the middle one settled a run, so it stays where recency puts it.
    const withRuns: ReadonlyArray<PickerRow> = [rows[0], { ...rows[1], run: 'completed' }, { ...rows[2], run: 'waiting' }]
    const state = threadPicker.start(withRuns)
    assert.deepStrictEqual(
      state.rows.map(row => row.thread.id),
      ['cccccccc-3', 'aaaaaaaa-1', 'bbbbbbbb-2'],
      'the waiting run leads, the rest keep recency, a settled run moves nothing',
    )
    const lines = threadPicker.lines({ state, now, project: '/tmp/project' })
    assert.isTrue(lines[1]?.startsWith('> 1.'), 'the waiting thread is selected first')
    assert.include(lines[1] ?? '', 'waiting')
    assert.include(lines[1] ?? '', 'oldest thread')
    assert.include(lines[1] ?? '', '2d')
    assert.isTrue(lines[3]?.startsWith('  2.'))
    assert.include(lines[3] ?? '', 'newest thread')
    assert.notInclude(lines.join('\n'), 'completed', 'a run that settled is not a state to resume')
  })

  it('keeps recency when no run is going', () => {
    assert.deepStrictEqual(
      threadPicker.start(rows).rows.map(row => row.thread.id),
      ['aaaaaaaa-1', 'bbbbbbbb-2', 'cccccccc-3'],
    )
  })

  it('moves with the arrow keys, wraps, and picks with a digit or Enter', () => {
    const start = threadPicker.start(rows)
    const down = threadPicker.step(start, key({ name: 'down' }))
    assert.strictEqual(down._tag, 'Redraw')
    if (down._tag !== 'Redraw') return
    assert.strictEqual(down.state.selected, 1)
    const up = threadPicker.step(down.state, key({ name: 'up' }))
    assert.isTrue(up._tag === 'Redraw' && up.state.selected === 0)
    const wrapped = threadPicker.step(start, key({ name: 'up' }))
    assert.isTrue(wrapped._tag === 'Redraw' && wrapped.state.selected === rows.length - 1)

    const digit = threadPicker.step(start, key({ input: '2', name: '2' }))
    assert.isTrue(digit._tag === 'Redraw' && digit.state.selected === 1)
    const outOfRange = threadPicker.step(start, key({ input: '9', name: '9' }))
    assert.strictEqual(outOfRange._tag, 'None')

    const picked = threadPicker.step(threadPicker.start(rows), key({ input: '3', name: '3' }))
    const chosen = picked._tag === 'Redraw' ? threadPicker.step(picked.state, key({ name: 'return' })) : picked
    assert.isTrue(chosen._tag === 'Pick' && chosen.thread.id === 'cccccccc-3')
  })

  it('cancels on Esc and Ctrl-C', () => {
    assert.strictEqual(threadPicker.step(threadPicker.start(rows), key({ name: 'escape' }))._tag, 'Cancel')
    assert.strictEqual(threadPicker.step(threadPicker.start(rows), key({ name: 'c', ctrl: true }))._tag, 'Cancel')
  })

  it('cuts a preview to one line and words the ages', () => {
    assert.isNull(pickerPreview(undefined))
    assert.strictEqual(pickerPreview(message('first line\n  second   line')), 'first line second line')
    const long = pickerPreview(message('x'.repeat(200))) ?? ''
    assert.strictEqual(long.length, 72)
    assert.isTrue(long.endsWith('…'))
    assert.deepStrictEqual(
      [0, 90_000, 3 * 3_600_000, 2 * 86_400_000].map(age => pickerAge({ now, at: now - age })),
      ['now', '1m', '3h', '2d'],
    )
  })
})
