import { Pending } from '@notrecode/threads/web/attachments'
import { outbox, type OutboxEntry } from '@notrecode/web-plugin/outbox'
import { Schema, type Stream } from 'effect'
import { Uploading } from './uploading.ts'

/**
 * A draft this page pressed into the queue and has not read back from the server. `sending`: `agent.queue.add` runs.
 * `queued`: the server said it holds it; the card's next read takes it over. `checking`: a reload or another tab left it
 * here, and the server is asked whether it arrived. `unconfirmed`: nobody knows, so the person may send it again under
 * the same id.
 */
export const QueueEntry = Schema.Struct({
  /** The sender id `agent.queue.add` goes with: the stored row's id, so a card and a repeated press both know it. */
  id: Schema.String,
  text: Schema.String,
  files: Schema.Array(Pending),
  place: Schema.NullOr(Schema.Int),
  annotations: Schema.Array(Schema.String),
  /** Who pressed it, `''` while the page does not know. */
  person: Schema.String,
  /** When it was pressed (ms since the epoch). */
  at: Schema.Number,
  state: Schema.Literals(['sending', 'queued', 'checking', 'unconfirmed']),
  /** Its files on their way, before the message itself goes: how many the server has. Null otherwise. */
  uploading: Schema.NullOr(Uploading),
  /** This browser holds a copy: a reload brings it back. */
  kept: Schema.Boolean,
  /**
   * It waits for the turn of the message pressed before it, which it would otherwise overtake: `new` was never sent,
   * `again` is a Send again, so the server is asked first whether it has it.
   */
  held: Schema.Literals(['', 'new', 'again']),
  /** How many of its files the copy goes without: they did not fit this browser's storage. */
  lost: Schema.Int,
})
export type QueueEntry = typeof QueueEntry.Type

const Body = Schema.Struct({
  text: Schema.String,
  files: Schema.Array(Pending),
  place: Schema.NullOr(Schema.Int),
  annotations: Schema.Array(Schema.String),
  lost: Schema.Int,
})

const store = outbox('queue', Body)

const read = (threadId: string): ReadonlyArray<QueueEntry> =>
  threadId === ''
    ? []
    : store.read(threadId).map(({ id, person, at, body }) => ({ ...body, id, person, at, state: 'checking', uploading: null, kept: true, held: '' }))

const written = (threadId: string, entry: QueueEntry): QueueEntry => {
  const { id, person, at, text, files, place, annotations } = entry
  const whole: OutboxEntry<typeof Body.Type> = { id, person, at, body: { text, files, place, annotations, lost: entry.lost } }
  if (store.put(threadId, whole)) return { ...entry, kept: true }
  if (files.length === 0) return entry
  // The words matter most: they are kept alone, and the row says what is missing.
  const lost = entry.lost + files.length
  return store.put(threadId, { ...whole, body: { ...whole.body, files: [], lost } }) ? { ...entry, kept: true, lost } : entry
}

/** Brings the browser's copies in line with an update of a thread's entries: a new one is written, one that left is dropped. */
const keep = (threadId: string, before: ReadonlyArray<QueueEntry>, after: ReadonlyArray<QueueEntry>): ReadonlyArray<QueueEntry> => {
  if (before === after) return after
  const known = new Set(before.map(entry => entry.id))
  const left = new Set(after.map(entry => entry.id))
  for (const entry of before) if (!left.has(entry.id)) store.drop(threadId, entry.id)
  return after.map(entry => (known.has(entry.id) || entry.kept ? entry : written(threadId, entry)))
}

/**
 * The entries once another tab wrote or dropped some: a new one is asked about, and so is one the other tab let go, which
 * the server then holds or nobody wants any more.
 */
const merged = (threadId: string, entries: ReadonlyArray<QueueEntry>): ReadonlyArray<QueueEntry> => {
  const stored = read(threadId)
  const ids = new Set(stored.map(entry => entry.id))
  const known = new Set(entries.map(entry => entry.id))
  const gone = (entry: QueueEntry) => entry.kept && entry.state !== 'queued' && !ids.has(entry.id)
  const added = stored.filter(entry => !known.has(entry.id))
  if (added.length === 0 && !entries.some(gone)) return entries
  return [...entries.map(entry => (gone(entry) ? { ...entry, state: 'checking' as const, kept: false } : entry)), ...added]
}

/** The queued messages this browser holds until the server confirmed them, one set per thread. */
export const QueueOutbox = {
  read,
  keep,
  merged,
  changes: (threadId: string): Stream.Stream<void> => store.changes(threadId),
} as const
