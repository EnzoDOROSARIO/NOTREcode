import { deviceStore } from '@notrecode/web-plugin/device-store'
import { Duration, Schema } from 'effect'

/**
 * Where an older page came from: the `device`, the `server`, or the server after the device's copy could not be drawn
 * (`refused`, `unanswered`). `again` is a page this tab had already read, which its memory would answer without a device.
 */
export type PageSource = 'device' | 'server' | 'refused' | 'unanswered' | 'again'

/** The upper bounds in milliseconds of each count in `within`; its last count is everything slower. */
const bounds = [25, 50, 100, 200, 400, 800, 1600]
const countFor = Duration.days(14)

const Tally = Schema.Struct({ reads: Schema.Number, millis: Schema.Number, within: Schema.Array(Schema.Number) })
/** Counts and times only: no thread, no participant, no content. */
const PageUse = Schema.Struct({ since: Schema.Number, device: Tally, server: Tally, refused: Tally, unanswered: Tally, again: Tally })
export type PageUse = typeof PageUse.Type

const none: typeof Tally.Type = { reads: 0, millis: 0, within: [0, 0, 0, 0, 0, 0, 0, 0] }
export const noUse: PageUse = { since: 0, device: none, server: none, refused: none, unanswered: none, again: none }

export interface PageRead {
  readonly source: PageSource
  /** From the view's question to the page, the access question included. */
  readonly millis: number
  readonly at: number
}

/** `use` with one more read, unchanged once two weeks have passed since the first. */
export const countRead = (use: PageUse, read: PageRead): PageUse => {
  const since = use.since === 0 ? read.at : use.since
  if (read.at - since >= Duration.toMillis(countFor)) return use
  const tally = use[read.source]
  const slot = bounds.filter(bound => read.millis > bound).length

  return {
    ...use,
    since,
    [read.source]: {
      reads: tally.reads + 1,
      millis: tally.millis + read.millis,
      within: tally.within.map((count, index) => (index === slot ? count + 1 : count)),
    },
  }
}

const kept = deviceStore('notrecode.stored-pages.use', PageUse, noUse)

/** Counts one read in this browser's own storage, which nothing sends anywhere (plans/work/web-sync-engine.md, w5tpages). */
export const recordRead = (read: PageRead): void => {
  const use = kept.read()
  const next = countRead(use, read)
  if (next !== use) kept.write(next)
}
