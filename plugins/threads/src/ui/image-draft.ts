import { Schema } from 'effect'
import { Attachments, maxPending, Pending } from '@notrecode/threads/web/attachments'

export const DraftSelection = Schema.Struct({ value: Schema.String, start: Schema.Number, end: Schema.Number })
export const DraftCaret = Schema.Struct({ value: Schema.String, offset: Schema.Number })
/** A change the page made to the draft for the person (the tray's ×): the field takes it as one Undo step while it holds `from`. */
export const DraftEdit = Schema.Struct({ from: Schema.String, value: Schema.String })
/** A picture taken out of the draft, and its place among the files. */
export const RemovedImage = Schema.Struct({ file: Pending, index: Schema.Number })
type RemovedImage = typeof RemovedImage.Type

const pattern = /(?<![\p{L}\p{N}_@])@Image[1-9]\d*(?![\p{L}\p{N}_])/gu
const tokens = (draft: string) => new Set([...draft.matchAll(pattern)].map(match => match[0]))
const withTrailingSpace = new RegExp(`${pattern.source} ?`, 'gu')

/** Keep labels stable when a lower-numbered image is removed. Only accepted files take a label. */
const add = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly items: ReadonlyArray<Pending>
  readonly selection?: typeof DraftSelection.Type
}) => {
  const used = tokens(input.draft)
  for (const file of input.pending) if (file.imageRef !== undefined) used.add(file.imageRef)
  const refs: Array<string> = []
  let number = 1
  const items = input.items.slice(0, maxPending - input.pending.length).map(file => {
    if (!Attachments.isImage(file.mediaType)) return file
    // A picture that came back with the words that name it (a pasted message's `@Image1`) keeps that name: nothing
    // renumbers it, and no second token is written beside the one already in the draft.
    if (file.imageRef !== undefined && used.has(file.imageRef)) return file
    while (used.has(`@Image${number}`)) number++
    const imageRef = `@Image${number++}`
    refs.push(imageRef)
    return { ...file, imageRef }
  })
  const pending = [...input.pending, ...items]
  if (refs.length === 0) return { pending, draft: input.draft, draftCaret: null }
  const selection = input.selection?.value === input.draft ? input.selection : undefined
  const before = input.draft.slice(0, selection?.start ?? input.draft.length)
  const after = input.draft.slice(selection?.end ?? input.draft.length)
  const spaceBefore = before !== '' && !/\s$/u.test(before) ? ' ' : ''
  const spaceAfter = after.startsWith(' ') ? '' : ' '
  const inserted = `${before}${spaceBefore}${refs.join(' ')}${spaceAfter}`
  const draft = inserted + after
  const offset = inserted.length + (spaceAfter === '' ? 1 : 0)
  return { pending: retain({ pending, draft }), draft, draftCaret: { value: draft, offset } }
}

const retain = (input: { readonly pending: ReadonlyArray<Pending>; readonly draft: string }) => {
  if (!input.pending.some(file => file.imageRef !== undefined)) return input.pending
  const kept = tokens(input.draft)
  return input.pending.every(file => file.imageRef === undefined || kept.has(file.imageRef))
    ? input.pending
    : input.pending.filter(file => file.imageRef === undefined || kept.has(file.imageRef))
}

/** The pictures taken out so far, the latest last: no more than a draft can hold, since each keeps its bytes. */
const keepRemoved = (removed: ReadonlyArray<RemovedImage>, more: ReadonlyArray<RemovedImage>) =>
  more.length === 0 ? removed : [...removed, ...more].slice(-maxPending)

/**
 * The files after the draft became `draft`: a picture whose name left goes to `removed`, and one whose name came back
 * (Undo) returns from there to its place (owner 2026-12-19: a picture removed by mistake was gone for good).
 */
const follow = (input: { readonly pending: ReadonlyArray<Pending>; readonly removed: ReadonlyArray<RemovedImage>; readonly draft: string }) => {
  const kept = retain(input)
  const gone = kept === input.pending ? [] : input.pending.flatMap((file, index) => (kept.includes(file) ? [] : [{ file, index }]))
  if (input.removed.length === 0) return { pending: kept, removed: keepRemoved(input.removed, gone) }
  const held = new Set(kept.map(file => file.imageRef))
  const named = [...tokens(input.draft)].filter(token => !held.has(token))
  const back = named
    .flatMap(token => input.removed.findLast(entry => entry.file.imageRef === token) ?? [])
    .sort((a, b) => a.index - b.index)
    .slice(0, Math.max(0, maxPending - kept.length))
  if (back.length === 0) return { pending: kept, removed: keepRemoved(input.removed, gone) }
  const pending = [...kept]
  for (const entry of back) pending.splice(entry.index, 0, entry.file)
  return {
    pending,
    removed: keepRemoved(
      input.removed.filter(entry => !back.includes(entry)),
      gone,
    ),
  }
}

const remove = (input: { readonly draft: string; readonly imageRef: string | undefined }) =>
  input.imageRef === undefined ? input.draft : input.draft.replace(withTrailingSpace, match => (match.trimEnd() === input.imageRef ? '' : match))

/** The tray's ×: the file leaves with every mention of it, and a picture waits in `removed` for Undo. */
const drop = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly removed: ReadonlyArray<RemovedImage>
  readonly index: number
}) => {
  const file = input.pending[input.index]
  const draft = remove({ draft: input.draft, imageRef: file?.imageRef })
  return {
    draft,
    pending: input.pending.filter((_, at) => at !== input.index),
    removed: keepRemoved(input.removed, file?.imageRef === undefined ? [] : [{ file, index: input.index }]),
    draftEdit: draft === input.draft ? null : { from: input.draft, value: draft },
  }
}

/**
 * A queued message taken back to edit (owner 2026-12-12: an edited queued message came back as plain words, its picture
 * gone): its words join the draft and its files the pending ones. A picture whose `@ImageN` the draft already uses takes
 * the next free number, renamed in its words too, so each name still points at one picture.
 */
const restore = (input: {
  readonly draft: string
  readonly pending: ReadonlyArray<Pending>
  readonly text: string
  readonly items: ReadonlyArray<Pending>
}) => {
  const used = tokens(input.draft)
  for (const file of input.pending) if (file.imageRef !== undefined) used.add(file.imageRef)
  const renames = new Map<string, string>()
  let number = 1
  const items = input.items.slice(0, maxPending - input.pending.length).map(file => {
    if (file.imageRef === undefined || !used.has(file.imageRef)) {
      if (file.imageRef !== undefined) used.add(file.imageRef)
      return file
    }
    while (used.has(`@Image${number}`)) number++
    const imageRef = `@Image${number++}`
    used.add(imageRef)
    renames.set(file.imageRef, imageRef)
    return { ...file, imageRef }
  })
  const text = renames.size === 0 ? input.text : input.text.replace(pattern, token => renames.get(token) ?? token)
  const draft = input.draft.trim() === '' ? text : `${input.draft.trimEnd()}\n\n${text}`
  return { draft, pending: [...input.pending, ...items] }
}

export const ImageDraft = { add, retain, follow, remove, drop, restore, pattern }
