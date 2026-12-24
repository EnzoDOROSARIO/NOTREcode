import { Effect, Queue, Stream } from 'effect'

/**
 * The mark in view of an anchored rail: the last mark whose target's top has passed the line, read on scroll once per
 * frame from the scroll box the rail sits beside. A column-reverse scroller (a transcript) counts its end from
 * scrollTop 0; any other scroller counts it from its scroll height. At the end the last mark is in view even when its
 * target sits below the line, and above the first mark the first one is. The ids are the rail's own marks; when the id
 * changes, the rail is offered it and, while the rail is shown, scrolls that mark into its own scroll (block: nearest).
 * Shared by the thread turn rail and the changelog's day rail (rule 15: one reader for both).
 */
export const watchInView = (
  anchor: HTMLElement,
  options: {
    readonly scroller: () => HTMLElement | null
    readonly marks: string
    readonly targetOf: (mark: HTMLElement) => HTMLElement | null
    readonly idOf: (mark: HTMLElement) => string
    readonly line: (scroller: HTMLElement) => number
  },
): Stream.Stream<string> =>
  Stream.callback<string>(queue =>
    Effect.gen(function* () {
      // The scroll box is found on each read: the rail can mount before it sits in its panel.
      const scrollerOf = options.scroller
      let frame = 0
      let last = ''
      const read = () => {
        frame = 0
        const scroller = scrollerOf()
        if (scroller === null) return
        const marks = anchor.querySelectorAll<HTMLElement>(options.marks)
        const line = options.line(scroller)
        let current = ''
        let currentMark: HTMLElement | null = null
        for (const mark of marks) {
          const target = options.targetOf(mark)
          if (target !== null && target.getBoundingClientRect().top <= line) {
            current = options.idOf(mark)
            currentMark = mark
          }
        }
        // Scrolled to the end: the last mark is in view even when its target sits below the line.
        const fromEnd =
          getComputedStyle(scroller).flexDirection === 'column-reverse'
            ? Math.abs(scroller.scrollTop)
            : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
        if (fromEnd <= 2) {
          const end = marks[marks.length - 1]
          if (end !== undefined) {
            current = options.idOf(end)
            currentMark = end
          }
        }
        // Scrolled above the first mark: the first one is in view.
        if (current === '') {
          const start = marks[0]
          if (start !== undefined) {
            current = options.idOf(start)
            currentMark = start
          }
        }
        if (current !== last) {
          last = current
          Queue.offerUnsafe(queue, current)
          // The marked mark stays in the rail's own scroll; a hidden rail (a phone's) keeps its scroll untouched.
          if (anchor.offsetParent !== null) currentMark?.scrollIntoView({ block: 'nearest' })
        }
      }
      const schedule = () => {
        if (frame === 0) frame = requestAnimationFrame(read)
      }
      // A scroll does not bubble: the capture phase hears the scroller's, whichever box it is by then.
      const onScroll = (event: Event) => {
        if (event.target === scrollerOf()) schedule()
      }
      // A new mark or a target drawn moves the line too, without a scroll: one read per frame at most. The rest of the
      // page (a thread list whose rows change while agents write) moves nothing here, and a read measures every target.
      const changed = new MutationObserver(records => {
        const scroller = scrollerOf()
        const ours = (target: Node) => anchor.contains(target) || target.contains(anchor) || scroller?.contains(target) === true
        if (records.some(record => ours(record.target))) schedule()
      })
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          document.addEventListener('scroll', onScroll, { capture: true, passive: true })
          changed.observe(document.body, { childList: true, subtree: true })
          schedule()
        }),
        () =>
          Effect.sync(() => {
            document.removeEventListener('scroll', onScroll, { capture: true })
            changed.disconnect()
            if (frame !== 0) cancelAnimationFrame(frame)
          }),
      )
      return yield* Effect.never
    }),
  )
