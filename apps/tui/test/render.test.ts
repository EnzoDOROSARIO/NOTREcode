import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import type { UserInput } from 'effect/Terminal'
import { makeInputDecoder } from '../src/input/keys.ts'
import { Paint } from '../src/render/paint.ts'
import { Canvas } from '../src/render/screen.ts'
import { Colors, detectColorDepth } from '../src/render/style.ts'
import { Text } from '../src/render/text.ts'
import { replay } from './harness.ts'

describe('text', () => {
  it('measures graphemes in terminal columns', () => {
    assert.strictEqual(Text.width('abc'), 3)
    assert.strictEqual(Text.width('é'), 1)
    assert.strictEqual(Text.width('e\u0301'), 1, 'a combining accent takes no column')
    assert.strictEqual(Text.width('日本'), 4)
    assert.strictEqual(Text.width('👍🏽'), 2)
  })

  it('wraps on words, breaks words wider than the line, and truncates with an ellipsis', () => {
    assert.deepStrictEqual(Text.wrap('the quick brown fox', 9), ['the quick', 'brown fox'])
    assert.deepStrictEqual(Text.wrap('abcdefghij', 4), ['abcd', 'efgh', 'ij'])
    assert.deepStrictEqual(Text.wrap('a\n\nb', 10), ['a', '', 'b'])
    assert.strictEqual(Text.truncate('hello world', 6), 'hello…')
    assert.strictEqual(Text.truncate('日本語', 4), '日…')
  })
})

describe('paint', () => {
  const size = { columns: 12, rows: 3 }
  const frame = (lines: ReadonlyArray<string>) => {
    const screen = Canvas.create(size.columns, size.rows)
    lines.forEach((line, y) => Canvas.put(screen, 0, y, line))
    return screen
  }

  it('repaints a first frame in full and the replayed bytes show the frame', () => {
    const next = frame(['hello', '日本 wide', 'end'])
    const bytes = Paint.frame({ previous: undefined, next, depth: 'none', cursor: null })
    assert.strictEqual(replay(bytes, size), Canvas.toPlainText(next))
  })

  it('writes only the changed run, and nothing when nothing changed', () => {
    const before = frame(['hello world', 'second', 'third'])
    const after = frame(['hello wOrld', 'second', 'third'])
    const bytes = Paint.frame({ previous: before, next: after, depth: 'none', cursor: null, previousCursor: null })
    // oxlint-disable-next-line eslint/no-control-regex -- the assertion is about escape sequences
    assert.match(bytes, /\u001b\[1;8H(\u001b\[[0-9;]*m)?O\u001b/u, 'one cursor move, then the changed cell')
    assert.notInclude(bytes, 'second', 'unchanged rows are not rewritten')
    assert.strictEqual(Paint.frame({ previous: after, next: after, depth: 'none', cursor: null, previousCursor: null }), '')
    assert.strictEqual(replay(Paint.frame({ previous: undefined, next: before, depth: 'none', cursor: null }) + bytes, size), Canvas.toPlainText(after))
  })

  it('redraws a wide grapheme whose second cell changed', () => {
    const before = frame(['日本'])
    const after = frame(['日x'])
    const bytes = Paint.frame({ previous: before, next: after, depth: 'none', cursor: null, previousCursor: null })
    assert.strictEqual(replay(Paint.frame({ previous: undefined, next: before, depth: 'none', cursor: null }) + bytes, size), Canvas.toPlainText(after))
  })

  it('moves the caret without rewriting cells', () => {
    const screen = frame(['abc'])
    const bytes = Paint.frame({ previous: screen, next: screen, depth: 'none', cursor: { x: 2, y: 0 }, previousCursor: null })
    assert.strictEqual(bytes, '\u001b[?2026h\u001b[1;3H\u001b[?25h\u001b[?2026l')
  })
})

describe('colors', () => {
  it('maps RGB to each depth and drops colors (not attributes) without color', () => {
    assert.strictEqual(Colors.to256(Colors.rgb('#ff0000')), 196)
    assert.strictEqual(Colors.to256(Colors.rgb('#808080')), 244)
    assert.strictEqual(Colors.to16(Colors.rgb('#ff0000')), 1)
    assert.strictEqual(Colors.to16(Colors.rgb('#ffffff')), 15)
    const style = { fg: Colors.rgb('#60a5fa'), bold: true }
    assert.strictEqual(Colors.sgr(style, 'truecolor'), '\u001b[0;1;38;2;96;165;250m')
    assert.strictEqual(Colors.sgr(style, '256'), '\u001b[0;1;38;5;75m')
    assert.strictEqual(Colors.sgr(style, 'none'), '\u001b[0;1m')
  })

  it('reads the depth from the environment', () => {
    assert.strictEqual(detectColorDepth({ NO_COLOR: '1', COLORTERM: 'truecolor' }), 'none')
    assert.strictEqual(detectColorDepth({ TERM: 'dumb' }), 'none')
    assert.strictEqual(detectColorDepth({ COLORTERM: 'truecolor', TERM: 'xterm' }), 'truecolor')
    assert.strictEqual(detectColorDepth({ TERM: 'xterm-256color' }), '256')
    assert.strictEqual(detectColorDepth({ TERM: 'xterm' }), '16')
  })
})

describe('input decoder', () => {
  const key = (name: string, input?: string, modifiers: Partial<UserInput['key']> = {}): UserInput => ({
    input: Option.fromUndefinedOr(input),
    key: { name, ctrl: false, meta: false, shift: false, ...modifiers },
  })
  const chars = (text: string) => text.split('').map(char => key(char === 'M' ? 'm' : char, char, { shift: char === 'M' }))

  it('names keys with their modifiers and keeps printable text', () => {
    const decode = makeInputDecoder()
    assert.deepStrictEqual(decode(key('k', '\u000b', { ctrl: true })), [{ _tag: 'Key', key: { id: 'ctrl+k', text: '' } }])
    assert.deepStrictEqual(decode(key('return', undefined, { meta: true })), [{ _tag: 'Key', key: { id: 'meta+return', text: '' } }])
    assert.deepStrictEqual(decode(key('tab', undefined, { shift: true })), [{ _tag: 'Key', key: { id: 'shift+tab', text: '' } }])
    assert.deepStrictEqual(decode(key('a', 'A', { shift: true })), [{ _tag: 'Key', key: { id: 'char', text: 'A' } }])
    assert.deepStrictEqual(decode(key('', 'é')), [{ _tag: 'Key', key: { id: 'char', text: 'é' } }])
  })

  it('a lone Esc is `escape`, though Node reports it with meta set (and Esc Esc the same)', () => {
    const decode = makeInputDecoder()
    assert.deepStrictEqual(decode(key('escape', undefined, { meta: true })), [{ _tag: 'Key', key: { id: 'escape', text: '' } }])
    assert.deepStrictEqual(decode(key('escape')), [{ _tag: 'Key', key: { id: 'escape', text: '' } }])
  })

  it('reassembles an SGR mouse report that the keypress parser split', () => {
    const decode = makeInputDecoder()
    const events = [key('undefined'), ...chars('65;10;5M')].flatMap(decode)
    assert.deepStrictEqual(events, [{ _tag: 'Mouse', action: 'wheel-down', x: 9, y: 4 }])
    const click = [key('undefined'), ...chars('0;3;4M')].flatMap(decode)
    assert.deepStrictEqual(click, [{ _tag: 'Mouse', action: 'press', x: 2, y: 3 }])
  })

  it('delivers a bracketed paste as one event whose newlines do not submit', () => {
    const decode = makeInputDecoder()
    const events = [key('paste-start'), ...chars('hi'), key('enter', '\n'), ...chars('there'), key('paste-end')].flatMap(decode)
    assert.deepStrictEqual(events, [{ _tag: 'Paste', text: 'hi\nthere' }])
  })
})
