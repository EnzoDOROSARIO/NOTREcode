/** One change `threads.countsWatch` hears of, as far as one reader's counts care. */
export type CountsChange =
  /** Only a message was added to `thread`. */
  | { readonly _tag: 'Message'; readonly thread: string; readonly author: string; readonly at: number }
  /** Anything else about `thread` changed: it is new, linked, renamed, moved or archived. */
  | { readonly _tag: 'Thread'; readonly thread: string }
  /** The reader read or marked something, or the bus dropped changes: nothing known before holds. */
  | { readonly _tag: 'Reader' }

/**
 * Whether a change can move `reader`'s counts, told from the changes before it. The first message someone else adds to a
 * thread after the reader's last mark can: the thread turns unread, stops being empty, done or settled. Until the reader
 * marks again the next ones move nothing, whoever writes them, unless the thread had time to settle in between. A turn
 * writes a message per step, so nearly every change is one of these.
 */
const forReader = (input: { readonly reader: string; readonly settleAfter: number }) => {
  const written = new Map<string, { readonly at: number; readonly byOther: boolean }>()

  return (change: CountsChange): boolean => {
    if (change._tag === 'Reader') {
      written.clear()
      return true
    }
    if (change._tag === 'Thread') {
      written.delete(change.thread)
      return true
    }
    const before = written.get(change.thread)
    const byOther = change.author !== input.reader
    written.set(change.thread, { at: change.at, byOther: byOther || before?.byOther === true })

    return before === undefined || change.at - before.at >= input.settleAfter || (byOther && !before.byOther)
  }
}

export class CountsMoves {
  static readonly forReader = forReader
}
