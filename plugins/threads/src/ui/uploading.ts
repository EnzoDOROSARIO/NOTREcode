import { Schema } from 'effect'

/** A message's files on their way to the server, which take their time before the message itself goes. */
export const Uploading = Schema.Struct({
  /** How many of them the server has. */
  done: Schema.Int,
  total: Schema.Int,
})
export type Uploading = typeof Uploading.Type

/** What a message says meanwhile, in the thread and in the queue: the file it is at, `Uploading 2 of 4…`. */
export const uploadingWords = ({ done, total }: Uploading) =>
  total === 1 ? 'Uploading…' : `Uploading ${String(Math.min(done + 1, total))} of ${String(total)}…`
