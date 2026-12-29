import type { HeldAnswer } from '@notrecode/transport/conditional-reads'
import { Option, Schema } from 'effect'

/**
 * The thread lists' answers for the page this tab loads next: written once as a page ends, taken by the one after it. They
 * name threads, so they are not in the device's lasting store: closing the tab drops them, and signing out clears them.
 */
const storageKey = 'notrecode.tab-answers'
/** In characters, of the about five million a tab may keep: unsent drafts are in the same storage and need the room more. */
export const tabAnswersMax = 500_000

const Kept = Schema.Struct({
  server: Schema.String,
  answers: Schema.Array(Schema.Tuple([Schema.String, Schema.Struct({ etag: Schema.String, value: Schema.Json })])),
})
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Kept))

const clear = (): void => {
  try {
    globalThis.sessionStorage?.removeItem(storageKey)
  } catch {
    // A browser that refuses storage kept nothing.
  }
}

/** Keeps `answers` (oldest first) for the next page of this tab: the newest that fit. */
const keep = (input: { readonly server: string; readonly answers: ReadonlyArray<HeldAnswer> }): void => {
  let room = tabAnswersMax
  const fitting = input.answers.toReversed().filter(answer => {
    const size = JSON.stringify(answer).length
    if (size > room) return false
    room -= size
    return true
  })
  if (fitting.length === 0) return clear()
  try {
    globalThis.sessionStorage?.setItem(storageKey, JSON.stringify({ server: input.server, answers: fitting.toReversed() }))
  } catch {
    // Full or refused: the next page reads its lists whole.
  }
}

/** What the page before this one kept of `server`, once: a duplicated tab or a later page never reads it again. */
const take = (server: string): ReadonlyArray<HeldAnswer> => {
  try {
    const kept = Option.getOrUndefined(decode(globalThis.sessionStorage?.getItem(storageKey)))
    clear()
    return kept?.server === server ? kept.answers : []
  } catch {
    return []
  }
}

export const TabAnswers = { clear, keep, take }
