import type { KeyPress } from '../input/keys.ts'
import { Text } from '../render/text.ts'
import type { Field } from './model.ts'
import { Pastes } from './pastes.ts'

const boundaries = (text: string): ReadonlyArray<number> => {
  const points = [0]
  let offset = 0
  for (const grapheme of Text.graphemes(text)) {
    offset += grapheme.length
    points.push(offset)
  }
  return points
}

const previousBoundary = (text: string, caret: number) => boundaries(text).findLast(point => point < caret) ?? 0
const nextBoundary = (text: string, caret: number) => boundaries(text).find(point => point > caret) ?? text.length
const lineStart = (text: string, caret: number) => text.lastIndexOf('\n', caret - 1) + 1
const lineEnd = (text: string, caret: number) => {
  const end = text.indexOf('\n', caret)
  return end === -1 ? text.length : end
}

const wordStart = (text: string, caret: number) => {
  let index = caret
  while (index > 0 && /\s/u.test(text[index - 1] ?? '')) index--
  while (index > 0 && !/\s/u.test(text[index - 1] ?? '')) index--
  return index
}

const wordEnd = (text: string, caret: number) => {
  let index = caret
  while (index < text.length && /\s/u.test(text[index] ?? '')) index++
  while (index < text.length && !/\s/u.test(text[index] ?? '')) index++
  return index
}

/** The selected range of a field, or null when the anchor is unset or sits on the caret. */
const selectionOf = (field: Field): { readonly from: number; readonly to: number } | null => {
  if (field.anchor === undefined || field.anchor === field.caret) return null
  return { from: Math.min(field.anchor, field.caret), to: Math.max(field.anchor, field.caret) }
}

const withoutSelection = (field: Field): Field => {
  const selected = selectionOf(field)
  if (selected === null) return field
  return { text: field.text.slice(0, selected.from) + field.text.slice(selected.to), caret: selected.from }
}

const at = (text: string, caret: number, anchor?: number): Field => {
  if (anchor === undefined) return { text, caret }
  return { text, caret, anchor }
}

/** Inserts text at the caret, replacing the selection; a typed character replaces a shift selection. */
export const insert = (field: Field, text: string): Field => {
  const base = withoutSelection(field)
  return at(base.text.slice(0, base.caret) + text + base.text.slice(base.caret), base.caret + text.length)
}

const moveTo = (field: Field, caret: number, extend: boolean): Field => (extend ? at(field.text, caret, field.anchor ?? field.caret) : at(field.text, caret))

const modifierParts = (key: KeyPress) => {
  const parts = key.id.split('+')
  return {
    name: parts.at(-1) ?? '',
    ctrl: parts.includes('ctrl'),
    alt: parts.includes('meta'),
    shift: parts.includes('shift'),
    super: parts.includes('super'),
  }
}

const deleteRange = (field: Field, from: number, to: number): Field => at(field.text.slice(0, from) + field.text.slice(to), from)

/**
 * Applies an editing key to a field. Returns `undefined` for keys that are not editing keys, so the caller can give them
 * another meaning (Enter submits, arrows move a list). `multiline` lets Ctrl+J insert a newline.
 */
export const editField = (field: Field, key: KeyPress, options: { readonly multiline: boolean }): Field | undefined => {
  const text = field.text
  const caret = field.caret
  const parts = modifierParts(key)
  const selected = selectionOf(field)
  switch (parts.name) {
    case 'char':
      return insert(field, key.text)
    case 'enter':
      return options.multiline ? insert(field, '\n') : undefined
    case 'backspace': {
      if (selected !== null) return deleteRange(field, selected.from, selected.to)
      if (caret === 0) return field
      // A paste chip is one token: backspace removes the marker whole, and the block goes with it.
      const chip = Pastes.chipAt(text, caret, 'back')
      if (chip !== undefined) return deleteRange(field, chip.from, chip.to)
      if (parts.ctrl || parts.alt) return deleteRange(field, wordStart(text, caret), caret)
      const from = previousBoundary(text, caret)
      return deleteRange(field, from, caret)
    }
    case 'delete': {
      if (selected !== null) return deleteRange(field, selected.from, selected.to)
      if (caret >= text.length) return field
      const chip = Pastes.chipAt(text, caret, 'forward')
      if (chip !== undefined) return deleteRange(field, chip.from, chip.to)
      if (parts.ctrl || parts.alt) return deleteRange(field, caret, wordEnd(text, caret))
      return deleteRange(field, caret, nextBoundary(text, caret))
    }
    case 'left':
    case 'right': {
      const direction = parts.name === 'left' ? -1 : 1
      if (parts.super) return moveTo(field, direction < 0 ? lineStart(text, caret) : lineEnd(text, caret), parts.shift)
      if (parts.ctrl || parts.alt) {
        const target = direction < 0 ? wordStart(text, caret) : wordEnd(text, caret)
        return moveTo(field, target, parts.shift)
      }
      return moveTo(field, direction < 0 ? previousBoundary(text, caret) : nextBoundary(text, caret), parts.shift)
    }
    case 'home':
      return parts.shift ? moveTo(field, 0, true) : moveTo(field, lineStart(text, caret), false)
    case 'end':
      return parts.shift ? moveTo(field, text.length, true) : moveTo(field, lineEnd(text, caret), false)
    case 'a':
      // ctrl+a selects the whole field, which typing, backspace and ctrl+u/k then replace; super+a is the same select
      // all with the caret at its end, as macOS reads it.
      if (!parts.ctrl) return parts.super ? at(text, text.length, 0) : undefined
      return at(text, 0, text.length)
    case 'e':
      if (!parts.ctrl) return undefined
      return moveTo(field, lineEnd(text, caret), parts.shift)
    case 'u':
      if (!parts.ctrl) return undefined
      if (selected !== null) return deleteRange(field, selected.from, selected.to)
      return deleteRange(field, lineStart(text, caret), caret)
    case 'k':
      if (!parts.ctrl) return undefined
      if (selected !== null) return deleteRange(field, selected.from, selected.to)
      return deleteRange(field, caret, lineEnd(text, caret))
    case 'w':
      if (!parts.ctrl) return undefined
      if (selected !== null) return deleteRange(field, selected.from, selected.to)
      return deleteRange(field, wordStart(text, caret), caret)
    default:
      return undefined
  }
}
