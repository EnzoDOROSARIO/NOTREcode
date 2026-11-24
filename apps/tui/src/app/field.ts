import { Text } from '../render/text.ts'
import type { KeyPress } from '../input/keys.ts'
import type { Field } from './model.ts'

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

export const insert = (field: Field, text: string): Field => ({
  text: field.text.slice(0, field.caret) + text + field.text.slice(field.caret),
  caret: field.caret + text.length,
})

/**
 * Applies an editing key to a field. Returns `undefined` for keys that are not editing keys, so the caller can give them
 * another meaning (Enter submits, arrows move a list). `multiline` lets Ctrl+J insert a newline.
 */
export const editField = (field: Field, key: KeyPress, options: { readonly multiline: boolean }): Field | undefined => {
  const text = field.text
  const caret = field.caret
  switch (key.id) {
    case 'char':
      return insert(field, key.text)
    case 'enter':
      return options.multiline ? insert(field, '\n') : undefined
    case 'backspace': {
      if (caret === 0) return field
      const from = previousBoundary(text, caret)
      return { text: text.slice(0, from) + text.slice(caret), caret: from }
    }
    case 'delete': {
      if (caret >= text.length) return field
      return { text: text.slice(0, caret) + text.slice(nextBoundary(text, caret)), caret }
    }
    case 'left':
      return { text, caret: previousBoundary(text, caret) }
    case 'right':
      return { text, caret: nextBoundary(text, caret) }
    case 'home':
    case 'ctrl+a':
      return { text, caret: text.lastIndexOf('\n', caret - 1) + 1 }
    case 'end':
    case 'ctrl+e': {
      const end = text.indexOf('\n', caret)
      return { text, caret: end === -1 ? text.length : end }
    }
    case 'ctrl+u': {
      const start = text.lastIndexOf('\n', caret - 1) + 1
      return { text: text.slice(0, start) + text.slice(caret), caret: start }
    }
    case 'ctrl+w':
    case 'meta+backspace': {
      const before = text.slice(0, caret).replace(/\S+\s*$/u, '')
      return { text: before + text.slice(caret), caret: before.length }
    }
    default:
      return undefined
  }
}
