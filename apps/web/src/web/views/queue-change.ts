import { Schema } from 'effect'

/**
 * What a queued message's row asks for (DSH's queue): move it to `index` (↑, ↓, a drag, Alt+↑/↓), take it out, steer the
 * running turn with it, run it next (the paper plane: first in the queue while a turn runs, at once otherwise), or put it
 * back in the composer to edit. The dock's row, the `page.thread.queue` command and the panel's Command share this one
 * shape, so a click and a driver run the same change.
 */
export const QueueChange = Schema.Union([
  Schema.TaggedStruct('Move', { index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  Schema.TaggedStruct('Remove', {}),
  Schema.TaggedStruct('SendNow', {}),
  Schema.TaggedStruct('RunNext', {}),
  Schema.TaggedStruct('Edit', {}),
])
export type QueueChange = typeof QueueChange.Type
