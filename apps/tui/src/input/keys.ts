import { Option } from 'effect'
import type { UserInput } from 'effect/Terminal'
import { decodeMouseReport } from './mouse.ts'

/**
 * A key press with a stable id: `ctrl+k`, `meta+return`, `shift+tab`, `up`, or `char` for printable text (in `text`).
 * Modifiers come in the order ctrl, meta, shift.
 */
export interface KeyPress {
  readonly id: string
  readonly text: string
}

export type InputEvent =
  | { readonly _tag: 'Key'; readonly key: KeyPress }
  | { readonly _tag: 'Paste'; readonly text: string }
  | { readonly _tag: 'Mouse'; readonly action: 'press' | 'release' | 'drag' | 'wheel-up' | 'wheel-down'; readonly x: number; readonly y: number }

const hasControl = (text: string) => Array.from(text).some(char => (char.codePointAt(0) ?? 0) < 0x20 || char === '\u007f')

const keyIdOf = (input: UserInput): KeyPress => {
  const text = Option.getOrElse(input.input, () => '')
  const key = input.key
  const printable = text !== '' && !key.ctrl && !key.meta && !hasControl(text) && key.name !== 'return' && key.name !== 'enter'
  if (printable && key.name !== 'tab') return { id: 'char', text }
  // Node's parser reports a lone Esc (after its escape-code timeout) and Esc Esc as `escape` with meta set.
  if (key.name === 'escape' && !key.ctrl) return { id: 'escape', text: '' }
  const name = key.name === '' || key.name === 'undefined' ? text : key.name
  const id = `${key.ctrl ? 'ctrl+' : ''}${key.meta ? 'meta+' : ''}${key.shift && !printable ? 'shift+' : ''}${name}`
  return { id, text: '' }
}

/**
 * Turns the `Terminal` service's key stream into input events. Node's keypress parser splits SGR mouse reports into an
 * unnamed `ESC [ <` key followed by their characters, and brackets a paste with `paste-start`/`paste-end`; this decoder
 * reassembles both, so a paste arrives as one event (its newlines never submit) and a click as one event.
 */
export const makeInputDecoder = () => {
  let mouse: string | null = null
  let paste: string | null = null
  return (input: UserInput): ReadonlyArray<InputEvent> => {
    const text = Option.getOrElse(input.input, () => '')
    const name = input.key.name
    if (paste !== null) {
      if (name === 'paste-end') {
        // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: the buffer is reset before returning
        const done = paste
        paste = null
        return [{ _tag: 'Paste', text: done }]
      }
      paste += name === 'return' || name === 'enter' ? '\n' : text
      return []
    }
    if (name === 'paste-start') {
      paste = ''
      return []
    }
    if (mouse !== null) {
      if (text === 'M' || text === 'm') {
        // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: the buffer is reset before parsing
        const body = mouse
        mouse = null
        const event = decodeMouseReport(body, text)
        return event === undefined ? [] : [event]
      }
      if (/^[0-9;]$/u.test(text)) {
        mouse += text
        return []
      }
      mouse = null
    }
    if (name === 'undefined' && text === '') {
      mouse = ''
      return []
    }
    return [{ _tag: 'Key', key: keyIdOf(input) }]
  }
}
