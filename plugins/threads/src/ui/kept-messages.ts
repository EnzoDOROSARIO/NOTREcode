import { Schema } from 'effect'
import { Message, type Message as ThreadMessage } from '@notrecode/threads/contracts'

/**
 * The messages a tab let go of (`message-window.ts`) stay in the page as data, without a row: a reader who scrolls back
 * to them sees them at once, also while the server is slow or silent (Telegram Web draws them from its own store too).
 * A stored message never changes, only a whole thread is replaced, and that empties this. So nothing here can be old.
 */

/** One side of the window: the messages right next to it, oldest first. */
const KeptSide = Schema.Struct({
  /** The cursor of the window they continue (`earlier` or `later`): with any other cursor they are not the next ones. */
  at: Schema.Number,
  messages: Schema.Array(Message),
  /** The cursor the server is asked with once these are drawn; null when the thread ends with them. */
  beyond: Schema.NullOr(Schema.Number),
})

export const KeptMessages = Schema.Struct({ earlier: Schema.NullOr(KeptSide), later: Schema.NullOr(KeptSide) })
export type KeptMessages = typeof KeptMessages.Type

export const noneKept: KeptMessages = { earlier: null, later: null }

/** How much is kept over both sides, in characters of JSON: one message can hold a megabyte of tool output, so a count says nothing. */
export const keptRoom = 4_000_000

const sizes = new WeakMap<ThreadMessage, number>()
const sizeOf = (message: ThreadMessage): number => {
  const known = sizes.get(message)
  if (known !== undefined) return known
  const size = JSON.stringify(message).length
  sizes.set(message, size)
  return size
}

interface Window {
  readonly messages: ReadonlyArray<ThreadMessage>
  readonly earlier: number | null
  readonly later: number | null
}

/** Drops the messages farthest from the reader until the rest fits: from the side that holds more, at its far end. */
const fitted = (kept: KeptMessages, room: number): KeptMessages => {
  const above = kept.earlier?.messages ?? []
  const below = kept.later?.messages ?? []
  let up = above.reduce((sum, message) => sum + sizeOf(message), 0)
  let down = below.reduce((sum, message) => sum + sizeOf(message), 0)
  if (up + down <= room) return kept
  let start = 0
  let end = below.length
  while (up + down > room) {
    const far = up >= down ? above[start] : below[end - 1]
    if (far === undefined) break
    if (up >= down) {
      up -= sizeOf(far)
      start += 1
    } else {
      down -= sizeOf(far)
      end -= 1
    }
  }
  const first = above[start]
  const last = below[end - 1]
  return {
    earlier:
      kept.earlier === null || first === undefined ? null : start === 0 ? kept.earlier : { ...kept.earlier, messages: above.slice(start), beyond: first.seq },
    later:
      kept.later === null || last === undefined ? null : end === below.length ? kept.later : { ...kept.later, messages: below.slice(0, end), beyond: last.seq },
  }
}

/** Keeps what the window `before` held and `messages`, a part of it, holds no more. */
export const keepRest = (kept: KeptMessages, before: Window, messages: ReadonlyArray<ThreadMessage>, room = keptRoom): KeptMessages => {
  const [first, last] = [messages[0], messages.at(-1)]
  if (first === undefined || last === undefined) return kept
  const above = before.messages.filter(message => message.seq < first.seq)
  const below = before.messages.filter(message => message.seq > last.seq)
  // Kept for a place the window has left since: only what continues this window is worth its room.
  const up = kept.earlier?.at === before.earlier ? kept.earlier : null
  const down = kept.later?.at === before.later ? kept.later : null
  return fitted(
    {
      earlier: above.length === 0 ? up : { at: first.seq, messages: [...(up?.messages ?? []), ...above], beyond: up === null ? before.earlier : up.beyond },
      later: below.length === 0 ? down : { at: last.seq, messages: [...below, ...(down?.messages ?? [])], beyond: down === null ? before.later : down.beyond },
    },
    room,
  )
}

/** The page next to the window at one end when it is kept: at most `count` messages, the cursor after them, and what stays kept. */
export const takeKept = (
  kept: KeptMessages,
  edge: 'earlier' | 'later',
  cursor: number | null,
  count: number,
): { readonly messages: ReadonlyArray<ThreadMessage>; readonly next: number | null; readonly kept: KeptMessages } | undefined => {
  const side = kept[edge]
  if (side === null || cursor === null || side.at !== cursor) return undefined
  const cut = Math.max(0, side.messages.length - count)
  const messages = edge === 'earlier' ? side.messages.slice(cut) : side.messages.slice(0, count)
  const rest = edge === 'earlier' ? side.messages.slice(0, cut) : side.messages.slice(count)
  const reached = edge === 'earlier' ? messages[0] : messages.at(-1)
  if (reached === undefined) return undefined
  if (rest.length === 0) return { messages, next: side.beyond, kept: { ...kept, [edge]: null } }
  return { messages, next: reached.seq, kept: { ...kept, [edge]: { ...side, at: reached.seq, messages: rest } } }
}
