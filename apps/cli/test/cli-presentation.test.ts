import { assert, describe, it } from '@effect/vitest'
import { type EmptyState, type ErrorBlock, type KeyValue, presentation, type StatusRole } from '../../../packages/cli-plugin/src/presentation.ts'
import { pickerAge } from '../src/thread-picker.ts'

/**
 * One frozen instant for every case: the age cases compare the shared vocabulary against the resume picker's own
 * spelling ([thread-picker.ts](../src/thread-picker.ts) `pickerAge`), so a reader sees the boundary both functions agree
 * on rather than a literal nobody can check. 2026-11-29T12:00:00Z, the day the CLI output audit ran.
 */
const frozen = Date.UTC(2026, 10, 29, 12)

/** The terminal's own control codes, so a test reads what a person sees on a terminal with colour off. */
const stripAnsi = (text: string): string => text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'gu'), '')

describe('cli presentation vocabulary', () => {
  it('words a frozen instant the way the resume picker does, and never invents an age for a time it does not have', () => {
    // The picker's unit forms, and the one it stops at: it floors to the unit and switches to a date after a week.
    const deltas: ReadonlyArray<readonly [number, string]> = [
      [0, 'now'],
      [59_000, 'now'],
      [60_000, '1m ago'],
      [90_000, '1m ago'],
      [59 * 60_000, '59m ago'],
      [60 * 60_000, '1h ago'],
      [3 * 3_600_000, '3h ago'],
      [23 * 3_600_000, '23h ago'],
      [24 * 3_600_000, '1d ago'],
      [2 * 86_400_000, '2d ago'],
      [7 * 86_400_000, 'Nov 22'],
    ]
    for (const [delta, expected] of deltas) {
      const at = frozen - delta
      const picker = pickerAge({ now: frozen, at })
      // The picker has no room for the word a list row leaves out: every unit it spells is the same unit, floored.
      const sameUnit = /^\d+[mhd]$/u.test(picker) ? `${picker} ago` : picker
      assert.strictEqual(sameUnit, expected, `the picker at now - ${delta}ms`)
      assert.strictEqual(presentation.relativeAge({ now: frozen, at }), expected)
    }

    // A stamp in the future is clock skew, not a countdown: `now`, never `in -5m` or a negative age.
    assert.strictEqual(presentation.relativeAge({ now: frozen, at: frozen + 5 * 60_000 }), 'now')
    // A read that filled no time (`startedAt` absent, a plugin that does not serve it) says so instead of `0s ago`.
    for (const at of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      const age = presentation.relativeAge({ now: frozen, at })
      assert.strictEqual(age, 'unknown')
      assert.notInclude(age, 'ago')
    }
    // `mao status` (apps/cli/src/commands/status.ts, `age`) words the same instants `0 s` / `2 min` / `3 h` / `2 d`:
    // rounded, with the unit spelled out. The shared primitive keeps the picker's floor, so once status.ts calls it the
    // two lines agree except for that rounding, which is the one change the migration makes on purpose.
    assert.strictEqual(pickerAge({ now: frozen, at: frozen - 90_000 }), '1m')
  })

  it('keeps a status readable as a word with colour off, because the colour repeats what the word already says', () => {
    const roles: ReadonlyArray<StatusRole> = ['ok', 'warning', 'error', 'info', 'idle']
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
    const path = '/home/me/.maocode/plugins/@acme/plugin-with-a-long-name/dist/index.mjs'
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
      next: { command: 'mao -p "hello"', why: 'starts one' },
    }
    assert.deepStrictEqual(presentation.emptyState(empty), ['no threads in /tmp/project', 'next: mao -p "hello" — starts one'])
    // Without a scope the subject stands alone, and a next action needs no reason to be copyable.
    assert.deepStrictEqual(presentation.emptyState({ subject: 'nothing runs here', next: { command: 'mao chat' } }), ['nothing runs here', 'next: mao chat'])

    const failure: ErrorBlock = { message: 'thread nope not found', hint: 'Run `mao threads list` to pick one.' }
    // The two lines `mao` already prints on stderr (cli.ts) and the REPL reuses, so one renderer replaces both.
    assert.deepStrictEqual(presentation.errorBlock(failure), ['error: thread nope not found', 'hint: Run `mao threads list` to pick one.'])
    assert.strictEqual(presentation.errorBlock(failure).length, 2)
  })

  it('measures the columns a line takes, so a caller pads by what the terminal shows', () => {
    assert.strictEqual(presentation.cellWidth('abc'), 3)
    assert.strictEqual(presentation.cellWidth('日本語'), 6)
    assert.strictEqual(presentation.cellWidth('e\u0301'), 1)
    assert.strictEqual(presentation.cellWidth(''), 0)
  })
})
