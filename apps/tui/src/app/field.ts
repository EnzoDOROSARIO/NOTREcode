import { Match, Schema } from 'effect'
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
const lineStart = (text: string, caret: number) => (caret === 0 ? 0 : text.lastIndexOf('\n', caret - 1) + 1)
const lineEnd = (text: string, caret: number) => {
  const end = text.indexOf('\n', caret)
  return end === -1 ? text.length : end
}

const vertical = (text: string, caret: number, direction: 'up' | 'down'): number => {
  const start = lineStart(text, caret)
  const end = lineEnd(text, caret)
  if ((direction === 'up' && start === 0) || (direction === 'down' && end === text.length)) return caret
  const target = direction === 'up' ? lineStart(text, start - 1) : end + 1
  const limit = Math.min(lineEnd(text, target), target + caret - start)
  return boundaries(text).findLast(point => point <= limit) ?? target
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
const insert = (field: Field, text: string): Field => {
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
const editField = (field: Field, key: KeyPress, options: { readonly multiline: boolean }): Field | undefined => {
  const edit = fieldShortcut(key)
  if (edit !== undefined) return applyFieldEdit(field, edit)
  switch (key.id) {
    case 'char':
      return insert(field, key.text)
    case 'enter':
    case 'ctrl+j':
      return options.multiline ? insert(field, '\n') : undefined
    default:
      return undefined
  }
}

const horizontal = Schema.Literals(['left', 'right', 'word-left', 'word-right', 'line-start', 'line-end'])
const movement = Schema.Union([horizontal, Schema.Literals(['up', 'down', 'draft-start', 'draft-end'])])
export const FieldEdit = Schema.Union([
  Schema.TaggedStruct('Move', { to: movement, extend: Schema.Boolean }),
  Schema.TaggedStruct('Delete', { to: horizontal }),
  Schema.TaggedStruct('SelectAll', { caret: Schema.Literals(['start', 'end']) }),
])
export type FieldEdit = typeof FieldEdit.Type

const editOffset = (text: string, caret: number, to: typeof movement.Type): number => {
  switch (to) {
    case 'left':
      return previousBoundary(text, caret)
    case 'right':
      return nextBoundary(text, caret)
    case 'word-left':
      return wordStart(text, caret)
    case 'word-right':
      return wordEnd(text, caret)
    case 'line-start':
      return lineStart(text, caret)
    case 'line-end':
      return lineEnd(text, caret)
    case 'draft-start':
      return 0
    case 'draft-end':
      return text.length
    case 'up':
    case 'down':
      return vertical(text, caret, to)
  }
}

const applyFieldEdit = (field: Field, edit: FieldEdit): Field => {
  const { text, caret } = field
  return Match.valueTags(edit, {
    Move: (edit): Field => moveTo(field, editOffset(text, caret, edit.to), edit.extend),
    SelectAll: (edit): Field => (edit.caret === 'start' ? at(text, 0, text.length) : at(text, text.length, 0)),
    Delete: (edit): Field => {
      const selected = selectionOf(field)
      if (selected !== null) return deleteRange(field, selected.from, selected.to)
      const offset = editOffset(text, caret, edit.to)
      if (offset === caret) return field
      // Character and word deletion treat the whole paste marker as a token.
      if (edit.to !== 'line-start' && edit.to !== 'line-end') {
        const chip = Pastes.chipAt(text, caret, offset < caret ? 'back' : 'forward')
        if (chip !== undefined) return deleteRange(field, chip.from, chip.to)
      }
      return deleteRange(field, Math.min(caret, offset), Math.max(caret, offset))
    },
  })
}

const fieldShortcut = (key: KeyPress): FieldEdit | undefined => {
  const parts = modifierParts(key)
  const word = parts.ctrl || parts.alt
  const move = (to: typeof movement.Type): FieldEdit => ({ _tag: 'Move', to, extend: parts.shift })
  const remove = (to: typeof horizontal.Type): FieldEdit => ({ _tag: 'Delete', to })
  switch (parts.name) {
    case 'left':
      return move(parts.super ? 'line-start' : word ? 'word-left' : 'left')
    case 'right':
      return move(parts.super ? 'line-end' : word ? 'word-right' : 'right')
    case 'up':
    case 'down':
      return parts.shift ? move(parts.name) : undefined
    case 'home':
      return move(parts.shift ? 'draft-start' : 'line-start')
    case 'end':
      return move(parts.shift ? 'draft-end' : 'line-end')
    case 'backspace':
      return remove(word ? 'word-left' : 'left')
    case 'delete':
      return remove(word ? 'word-right' : 'right')
    case 'a':
      return parts.ctrl || parts.super ? { _tag: 'SelectAll', caret: parts.ctrl ? 'start' : 'end' } : undefined
    case 'b':
      return parts.alt ? move('word-left') : undefined
    case 'f':
      return parts.alt ? move('word-right') : undefined
    case 'd':
      return parts.alt ? remove('word-right') : undefined
    case 'e':
      return parts.ctrl ? move('line-end') : undefined
    case 'u':
      return parts.ctrl ? remove('line-start') : undefined
    case 'k':
      return parts.ctrl ? remove('line-end') : undefined
    case 'w':
      return parts.ctrl ? remove('word-left') : undefined
    default:
      return undefined
  }
}

export class FieldEditor {
  static readonly apply = applyFieldEdit
  static readonly key = editField
  static readonly insert = insert
  static readonly move = moveTo
  static readonly selection = selectionOf
  static readonly shortcut = fieldShortcut
}
