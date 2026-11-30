import { Text } from '../render/text.ts'
import type { InputEvent, KeyPress } from './keys.ts'

/**
 * Raw terminal input, parsed here instead of through Node's readline keypress parser.
 *
 * The kitty keyboard protocol (`CSI code;modifiers u`), xterm's modifyOtherKeys (`CSI 27;modifiers;code ~`) and the
 * legacy xterm sequences all arrive as escape sequences. Node's parser drops the sequence for keys it does not name
 * (a kitty `Ctrl+A` arrives as one unnamed key with no text), so the TUI reads stdin bytes itself and decodes them.
 * Provenance: the protocol list and modifier bitmask follow Kitty's keyboard protocol and xterm's modifyOtherKeys,
 * and opencode's TUI enables the same kitty protocol through OpenTUI (`useKittyKeyboard: {}`).
 */

interface Modifiers {
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly super: boolean
}

const noModifiers: Modifiers = { ctrl: false, alt: false, shift: false, super: false }

/** Kitty and xterm both encode modifiers as `1 + bitmask`: shift 1, alt 2, ctrl 4, super 8. */
const modifiersOf = (param: number): Modifiers => {
  const bits = Math.max(0, param - 1)
  return { ctrl: (bits & 4) !== 0, alt: (bits & 2) !== 0, shift: (bits & 1) !== 0, super: (bits & 8) !== 0 }
}

const named = (name: string, modifiers: Modifiers): KeyPress => ({
  id: `${modifiers.ctrl ? 'ctrl+' : ''}${modifiers.alt ? 'meta+' : ''}${modifiers.shift ? 'shift+' : ''}${modifiers.super ? 'super+' : ''}${name}`,
  text: '',
})

const character = (char: string): KeyPress => ({ id: 'char', text: char })

const controlKey = (byte: number): InputEvent | undefined => {
  if (byte === 0) return { _tag: 'Key', key: named('space', { ...noModifiers, ctrl: true }) }
  if (byte === 8) return { _tag: 'Key', key: named('backspace', { ...noModifiers, ctrl: true }) }
  if (byte === 9) return { _tag: 'Key', key: named('tab', noModifiers) }
  if (byte === 10) return { _tag: 'Key', key: named('j', { ...noModifiers, ctrl: true }) }
  if (byte === 13) return { _tag: 'Key', key: named('return', noModifiers) }
  if (byte === 27) return { _tag: 'Key', key: named('escape', noModifiers) }
  if (byte === 127) return { _tag: 'Key', key: named('backspace', noModifiers) }
  if (byte >= 1 && byte <= 26) return { _tag: 'Key', key: named(String.fromCharCode(byte + 96), { ...noModifiers, ctrl: true }) }
  if (byte >= 28 && byte <= 31) {
    const names = ['\\', ']', '^', '_']
    return { _tag: 'Key', key: named(names[byte - 28] ?? '', { ...noModifiers, ctrl: true }) }
  }
  return undefined
}

const keyNameOfCode = (code: number): string | undefined => {
  switch (code) {
    case 9:
      return 'tab'
    case 13:
      return 'return'
    case 27:
      return 'escape'
    case 32:
      return 'space'
    case 127:
      return 'backspace'
    case 57344:
      return 'escape'
    case 57345:
      return 'return'
    case 57346:
      return 'tab'
    case 57347:
      return 'backspace'
    case 57348:
      return 'insert'
    case 57349:
      return 'delete'
    case 57350:
      return 'left'
    case 57351:
      return 'right'
    case 57352:
      return 'up'
    case 57353:
      return 'down'
    case 57354:
      return 'pageup'
    case 57355:
      return 'pagedown'
    case 57356:
      return 'home'
    case 57357:
      return 'end'
    case 57364:
    case 57365:
    case 57366:
    case 57367:
    case 57368:
    case 57369:
    case 57370:
    case 57371:
    case 57372:
    case 57373:
    case 57374:
    case 57375:
      return `f${code - 57363}`
    default:
      return undefined
  }
}

const kittyKey = (body: string): InputEvent | undefined => {
  const [keyPart, modifierPart] = body.split(';')
  const code = Number.parseInt(keyPart ?? '', 10)
  if (Number.isNaN(code)) return undefined
  const modifiers = modifiersOf(Number.parseInt(modifierPart?.split(':')[0] ?? '1', 10))
  const functional = keyNameOfCode(code)
  if (functional !== undefined) return { _tag: 'Key', key: named(functional, modifiers) }
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return undefined
  const char = String.fromCodePoint(code)
  if (modifiers.ctrl || modifiers.alt || modifiers.super || modifiers.shift) return { _tag: 'Key', key: named(char.toLowerCase(), modifiers) }
  return { _tag: 'Key', key: character(char) }
}

const functionKey = (final: string): string | undefined => {
  switch (final) {
    case 'P':
      return 'f1'
    case 'Q':
      return 'f2'
    case 'R':
      return 'f3'
    case 'S':
      return 'f4'
    default:
      return undefined
  }
}

const legacyKeyName = (final: string): string | undefined => {
  switch (final) {
    case 'A':
      return 'up'
    case 'B':
      return 'down'
    case 'C':
      return 'right'
    case 'D':
      return 'left'
    case 'F':
      return 'end'
    case 'H':
      return 'home'
    default:
      return undefined
  }
}

const numberedKeyName = (number: number): string | undefined => {
  switch (number) {
    case 1:
    case 7:
      return 'home'
    case 2:
      return 'insert'
    case 3:
      return 'delete'
    case 4:
    case 8:
      return 'end'
    case 5:
      return 'pageup'
    case 6:
      return 'pagedown'
    case 11:
    case 12:
    case 13:
    case 14:
    case 15:
    case 17:
    case 18:
    case 19:
    case 20:
    case 21:
    case 23:
    case 24: {
      const rank = [11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 23, 24].indexOf(number)
      return `f${rank + 1}`
    }
    default:
      return undefined
  }
}

/**
 * SGR 1006 annexes the wheel to the button, in its low two bits: `64` up, `65` down, `66` left, `67` right, with shift,
 * alt and ctrl in the bits above. The vertical terminal has nothing to scroll sideways, so only the vertical directions
 * become an action; a side report is consumed and dropped rather than read as a notch up or down.
 */
const wheelDirection = (button: number): 'wheel-up' | 'wheel-down' | undefined => {
  switch (button & 3) {
    case 0:
      return 'wheel-up'
    case 1:
      return 'wheel-down'
    default:
      return undefined
  }
}

const mouseEvent = (body: string, final: string): InputEvent | undefined => {
  const [b, x, y] = body.split(';').map(part => Number.parseInt(part, 10))
  if (b === undefined || x === undefined || y === undefined || [b, x, y].some(Number.isNaN)) return undefined
  const position = { x: x - 1, y: y - 1 }
  if ((b & 64) !== 0) {
    const action = wheelDirection(b)
    return action === undefined ? undefined : { _tag: 'Mouse', action, ...position }
  }
  if ((b & 32) !== 0) return { _tag: 'Mouse', action: 'drag', ...position }
  return { _tag: 'Mouse', action: final === 'M' ? 'press' : 'release', ...position }
}

const csiKey = (body: string, final: string): InputEvent | undefined => {
  if (body.startsWith('<')) return mouseEvent(body.slice(1), final)
  // Terminal reports (kitty `CSI ? flags u`, mode sets `CSI > ...`) are not keys.
  if (body.startsWith('?') || body.startsWith('>')) return undefined
  if (final === 'u') {
    const kitty = kittyKey(body)
    if (kitty !== undefined) return kitty
    if (body === '') return { _tag: 'Key', key: named('escape', noModifiers) }
    return undefined
  }
  if (final === '~') {
    const parts = body.split(';').map(part => Number.parseInt(part, 10))
    const [first] = parts
    if (first === 27) {
      const modifiers = modifiersOf(parts[1] ?? 1)
      const code = parts[2] ?? 0
      const functional = keyNameOfCode(code)
      if (functional !== undefined) return { _tag: 'Key', key: named(functional, modifiers) }
      if (code < 32 || code === 127) return undefined
      const char = String.fromCodePoint(code)
      return modifiers.ctrl || modifiers.alt || modifiers.super || modifiers.shift
        ? { _tag: 'Key', key: named(char.toLowerCase(), modifiers) }
        : { _tag: 'Key', key: character(char) }
    }
    if (first === undefined || Number.isNaN(first)) return undefined
    const modifiers = modifiersOf(parts[1] ?? 1)
    const name = numberedKeyName(first)
    return name === undefined ? undefined : { _tag: 'Key', key: named(name, modifiers) }
  }
  if (final === 'Z') return { _tag: 'Key', key: named('tab', { ...noModifiers, shift: true }) }
  // rxvt sends lowercase CSI arrows for Shift and lowercase SS3 arrows for Ctrl.
  if (body === '' && /^[a-d]$/u.test(final)) {
    const name = legacyKeyName(final.toUpperCase())
    if (name !== undefined) return { _tag: 'Key', key: named(name, { ...noModifiers, shift: true }) }
  }
  const legacy = legacyKeyName(final)
  if (legacy !== undefined) {
    const [, modifier] = body.split(';')
    const modifiers = modifiersOf(Number.parseInt(modifier ?? '1', 10))
    return { _tag: 'Key', key: named(legacy, modifiers) }
  }
  const fKey = functionKey(final)
  if (fKey !== undefined) {
    const modifiers = modifiersOf(Number.parseInt(body.split(';')[1] ?? '1', 10))
    return { _tag: 'Key', key: named(fKey, modifiers) }
  }
  return undefined
}

const ss3Key = (final: string): InputEvent | undefined => {
  const ctrl = /^[a-d]$/u.test(final)
  const name = legacyKeyName(ctrl ? final.toUpperCase() : final)
  if (name !== undefined) return { _tag: 'Key', key: named(name, { ...noModifiers, ctrl }) }
  const fKey = functionKey(final)
  return fKey === undefined ? undefined : { _tag: 'Key', key: named(fKey, noModifiers) }
}

const csiEnd = (buffer: string): number => {
  for (let index = 2; index < buffer.length; index++) {
    const code = buffer.charCodeAt(index)
    if (code >= 0x40 && code <= 0x7e && code !== 0x3a && code !== 0x3b && code !== 0x3c) return index
  }
  return -1
}

const metaKey = (value: string, byte: number | undefined): InputEvent | undefined => {
  if (byte === 127) return { _tag: 'Key', key: named('backspace', { ...noModifiers, alt: true }) }
  if (byte === 13) return { _tag: 'Key', key: named('return', { ...noModifiers, alt: true }) }
  if (byte !== undefined && byte < 32) {
    const control = controlKey(byte)
    if (control === undefined || control._tag !== 'Key') return undefined
    return { _tag: 'Key', key: { id: control.key.id.replace(/^ctrl\+/u, 'ctrl+meta+'), text: '' } }
  }
  if (value === '') return { _tag: 'Key', key: named('escape', { ...noModifiers, alt: true }) }
  const grapheme = Text.graphemes(value)[0] ?? value
  return { _tag: 'Key', key: named(grapheme.toLowerCase(), { ...noModifiers, alt: true }) }
}

/**
 * A stateful raw decoder: chunks from stdin can split an escape sequence, so the tail is kept until the sequence is
 * complete. A lone Esc is emitted at once (the terminal sends Alt+key in one chunk), which keeps Esc responsive.
 */
export const makeRawDecoder = () => {
  let buffer = ''
  return {
    push: (chunk: string): ReadonlyArray<InputEvent> => {
      buffer += chunk
      const events: Array<InputEvent> = []
      while (buffer !== '') {
        if (buffer.startsWith('\u001b[200~')) {
          const end = buffer.indexOf('\u001b[201~', 6)
          if (end === -1) break
          events.push({ _tag: 'Paste', text: buffer.slice(6, end).replace(/\r\n/gu, '\n') })
          buffer = buffer.slice(end + 6)
          continue
        }
        const first = buffer[0] ?? ''
        const code = buffer.charCodeAt(0)
        if (first !== '\u001b') {
          if (code < 32 || code === 127) {
            const event = controlKey(code)
            if (event !== undefined) events.push(event)
            buffer = buffer.slice(1)
            continue
          }
          const grapheme = Text.graphemes(buffer)[0] ?? first
          events.push({ _tag: 'Key', key: character(grapheme) })
          buffer = buffer.slice(grapheme.length)
          continue
        }
        if (buffer.length === 1) {
          events.push({ _tag: 'Key', key: named('escape', noModifiers) })
          buffer = ''
          break
        }
        const second = buffer[1]
        if (second === '[') {
          const end = csiEnd(buffer)
          if (end === -1) break
          const event = csiKey(buffer.slice(2, end), buffer[end] ?? '')
          if (event !== undefined) events.push(event)
          buffer = buffer.slice(end + 1)
          continue
        }
        if (second === 'O') {
          if (buffer.length < 3) break
          const event = ss3Key(buffer[2] ?? '')
          if (event !== undefined) events.push(event)
          buffer = buffer.slice(3)
          continue
        }
        if (second === ']') {
          const bell = buffer.indexOf('\u0007', 2)
          const terminator = buffer.indexOf('\u001b\\', 2)
          const end = bell === -1 ? terminator : terminator === -1 ? bell : Math.min(bell, terminator)
          if (end === -1) break
          buffer = buffer.slice(end + (buffer[end] === '\u0007' ? 1 : 2))
          continue
        }
        if (second === 'P' || second === '^' || second === '_') {
          const terminator = buffer.indexOf('\u001b\\', 2)
          if (terminator === -1) break
          buffer = buffer.slice(terminator + 2)
          continue
        }
        if (second === '\u001b') {
          events.push({ _tag: 'Key', key: named('escape', noModifiers) })
          buffer = buffer.slice(1)
          continue
        }
        const grapheme = Text.graphemes(buffer.slice(1))[0] ?? second ?? ''
        const event = metaKey(grapheme, grapheme.charCodeAt(0))
        if (event !== undefined) events.push(event)
        buffer = buffer.slice(1 + grapheme.length)
      }
      return events
    },
  }
}
