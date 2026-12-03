import { QuoteMarks } from '@maocode/web-plugin/quote-marks'
import { Effect } from 'effect'

/** How long a reveal waits for the opened row to be drawn: the row opens through the timeline's facts, a frame or two. */
const revealWaitMs = 2_000

/**
 * A group's line pressed (`page.timeline.tool.reveal`): the call `callId` opens through the thread view, then this
 * scrolls its row in the scroller `root` into view and washes its head with the highlight a quote's reveal uses. Loaded
 * with the first reveal, so a page that never opens a group carries none of it. Answers whether the row was drawn.
 */
const reveal = (input: { readonly root: string; readonly callId: string }): Effect.Effect<boolean> => {
  const selector = `[data-call="${CSS.escape(input.callId)}"]:has([data-part="tool-body"])`
  const drawn = Effect.callback<Element>(resume => {
    const scroller = document.getElementById(input.root)
    if (scroller === null) return
    const found = scroller.querySelector(selector)
    if (found !== null) return resume(Effect.succeed(found))
    const observer = new MutationObserver(() => {
      const row = scroller.querySelector(selector)
      if (row === null) return
      observer.disconnect()
      resume(Effect.succeed(row))
    })
    observer.observe(scroller, { childList: true, subtree: true })
    return Effect.sync(() => observer.disconnect())
  })
  return drawn.pipe(
    Effect.timeout(revealWaitMs),
    Effect.map(row => {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' })
      QuoteMarks.flash({ element: row.querySelector('[data-part="tool-head"]') ?? row })
      return true
    }),
    Effect.orElseSucceed(() => false),
  )
}

export class CallReveal {
  static readonly reveal = reveal
}
