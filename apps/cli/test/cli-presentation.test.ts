import { assert, describe, it } from '@effect/vitest'
import { type EmptyState, type ErrorBlock, type KeyValue, presentation, type StatusRole } from '../../../packages/cli-plugin/src/presentation.ts'

/** The terminal's own control codes, so a test reads what a person sees on a terminal with colour off. */
const stripAnsi = (text: string): string => text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'gu'), '')

describe('cli presentation vocabulary', () => {
  it('keeps a status readable as a word with colour off, because the colour repeats what the word already says', () => {
    const roles: ReadonlyArray<StatusRole> = ['ok', 'warning', 'error', 'info', 'idle', 'pending', 'running', 'waiting', 'cancelled']
    for (const role of roles) {
      const plain = presentation.statusLabel(role)
      // NO_COLOR, a pipe, `--no-color`: the stripped text is the same text, glyph for glyph.
      assert.strictEqual(stripAnsi(presentation.statusLabel(role, { color: true })), plain)
      assert.strictEqual(presentation.statusLabel(role, { color: false }), plain)
      // No glyph either: a terminal that cannot show it still reads the word, never an empty cell.
      assert.strictEqual(presentation.statusLabel(role, { glyph: false, color: false }), role)
      assert.include(plain, role)
    }
    assert.strictEqual(presentation.statusLabel('ok'), '✓ ok')
    assert.strictEqual(presentation.statusLabel('error', { glyph: false }), 'error')
  })

  it('aligns a key/value block on the widest key, leaves out a key the read did not fill and wraps a long value', () => {
    const rows: ReadonlyArray<KeyValue> = [
      { key: 'home', value: '/tmp/home' },
      // A plugin this installation leaves off answers nothing: the row is left out, not printed empty.
      { key: 'model', value: null },
      { key: 'approvals', value: 'ask' },
      { key: 'project', value: '/tmp/project' },
      { key: 'title', value: undefined },
      { key: 'boot', value: '' },
    ]
    assert.deepStrictEqual(presentation.keyValues(rows), ['home      /tmp/home', 'approvals ask', 'project   /tmp/project'])
    assert.deepStrictEqual(presentation.keyValues([{ key: 'model', value: null }]), [])

    // A value wider than the column it has wraps under itself: a path or an id is never cut, and the block never
    // crosses the terminal width it was given.
    const path = '/home/me/.notrecode/plugins/@acme/plugin-with-a-long-name/dist/index.mjs'
    const wrapped = presentation.keyValues([{ key: 'file', value: path }], { width: 40 })
    assert.isAbove(wrapped.length, 1)
    for (const line of wrapped) assert.isAtMost(line.length, 40)
    assert.isTrue(wrapped[0]?.startsWith('file '), wrapped[0])
    const rejoined = wrapped.map((line, index) => (index === 0 ? line.slice(5) : line.trimStart())).join('')
    assert.strictEqual(rejoined, path)
    for (const line of wrapped.slice(1)) assert.isTrue(line.startsWith('     '), 'a continuation sits under the value')

    // The width is counted in cells, not in code units: three wide characters take six columns, so the eighteen columns
    // left of the key hold nine of them — a count of code points proves the wrap measured cells, without asking this
    // module's own `cellWidth` what it thinks a cell is.
    const wide = presentation.keyValues([{ key: 'label', value: '日本語'.repeat(10) }], { width: 24 })
    const cells = wide.map((line, index) => (index === 0 ? line.slice(6) : line.trimStart()))
    assert.isAbove(cells.length, 1)
    for (const cell of cells) assert.isAtMost([...cell].length, 9, cell)
    assert.strictEqual(cells.join(''), '日本語'.repeat(10))
  })

  it('gives an empty state one command to run next and a failure one hint, never a dead end', () => {
    const empty: EmptyState = {
      subject: 'no threads',
      scope: 'in /tmp/project',
      next: { command: 'notre -p "hello"', why: 'starts one' },
    }
    assert.deepStrictEqual(presentation.emptyState(empty), ['no threads in /tmp/project', 'next: notre -p "hello" — starts one'])
    // Without a scope the subject stands alone, and a next action needs no reason to be copyable.
    assert.deepStrictEqual(presentation.emptyState({ subject: 'nothing runs here', next: { command: 'notre chat' } }), [
      'nothing runs here',
      'next: notre chat',
    ])

    const failure: ErrorBlock = { message: 'thread nope not found', hint: 'Run `notre threads list` to pick one.' }
    // The two lines `notre` already prints on stderr (cli.ts) and the REPL reuses, so one renderer replaces both.
    assert.deepStrictEqual(presentation.errorBlock(failure), ['error: thread nope not found', 'hint: Run `notre threads list` to pick one.'])
    assert.strictEqual(presentation.errorBlock(failure).length, 2)
  })

  it('measures the columns a line takes, so a caller pads by what the terminal shows', () => {
    assert.strictEqual(presentation.cellWidth('abc'), 3)
    assert.strictEqual(presentation.cellWidth('日本語'), 6)
    assert.strictEqual(presentation.cellWidth('e\u0301'), 1)
    assert.strictEqual(presentation.cellWidth(''), 0)
  })
})
