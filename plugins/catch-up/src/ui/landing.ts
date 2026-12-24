import { Mount } from '@effect/ui'
import { Effect, Queue, Schema, Stream } from 'effect'

/**
 * The timeline's side of the "Since you left" row: it waits until the thread view read the reader's place (`data-seen="read"`)
 * and drew its messages (the thread view itself opens the pane on the "Since you left" line), and reports where the
 * reader is. The row's Model keeps only these reports; a jump to the line it asks for comes back as an arg (`jump`).
 */

export const Jump = Schema.Struct({ at: Schema.Number })

export const LandingReport = Schema.Union([
  /** The pane opened on the line; `seq` is the reader's place it marks. */
  Schema.TaggedStruct('Landed', { seq: Schema.Number }),
  /** The thread opened with nothing new: the row stays away. */
  Schema.TaggedStruct('NothingNew', {}),
  Schema.TaggedStruct('Scrolled', {
    dividerAbove: Schema.Boolean,
    /** The reader's place while the timeline does not hold its line (a long absence, a jump elsewhere); 0 when it does. */
    away: Schema.Number,
  }),
  /** The reader scrolled from the line to the newest message: nothing is left to catch up on. */
  Schema.TaggedStruct('ReadToEnd', {}),
  /** New messages arrived while this panel is in view and its window focused: the recap is read again. */
  Schema.TaggedStruct('Grew', {}),
  /** J pressed in this panel (or on the page, for the first panel). */
  Schema.TaggedStruct('PressedJump', {}),
])
export type LandingReport = typeof LandingReport.Type

/** Room left above the line, so the last read message peeks in. */
const peek = 48

/** How far from the newest message still counts as being at it. */
const nearEnd = 40

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]') !== null)

export const Landing = Mount.makeStream('CatchUpLanding', { args: { jump: Schema.NullOr(Jump) } }, (element: Element, initial, changes) =>
  Stream.callback<LandingReport>(queue =>
    Effect.gen(function* () {
      const panel = element.closest('[data-thread-panel]') ?? element.ownerDocument.body
      const scroller = panel.querySelector<HTMLElement>('[id^="thread-scroll"]')
      if (scroller === null) return yield* Effect.never
      const report = (message: LandingReport) => {
        Queue.offerUnsafe(queue, message)
      }
      let landed = false
      /** The reader's place the reported line marks; null while the thread has no line. */
      let marked: number | null = null
      /** How far below the line the reader has read, in px, and whether the pane moves by their hand. */
      let readTo = 0
      let byHand = false
      let readToEnd = false
      let jumped = initial.jump?.at ?? 0
      let counted = 0
      let last: string | null = null

      const divider = () => scroller.querySelector<HTMLElement>('[data-part="since"]')
      const placeAway = () => Number(scroller.getAttribute('data-place-away') ?? '0')
      let away = placeAway()
      const messageCount = () => scroller.querySelectorAll('[data-message-id]').length
      const toDivider = () => {
        const line = divider()
        if (line === null) return
        scroller.scrollBy({ top: line.getBoundingClientRect().top - scroller.getBoundingClientRect().top - peek })
      }
      const where = () => {
        const line = divider()
        const dividerAbove = line !== null && line.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top
        const key = `${String(dividerAbove)}:${String(away)}`
        if (key === last) return
        last = key
        report({ _tag: 'Scrolled', dividerAbove, away })
      }
      const placeOf = (line: HTMLElement) => Number(line.getAttribute('data-seq') ?? '0')
      const mark = (line: HTMLElement) => {
        marked = placeOf(line)
        readToEnd = false
        readTo = scroller.getBoundingClientRect().bottom - line.getBoundingClientRect().top
        report({ _tag: 'Landed', seq: marked })
        where()
      }
      /** The line waits outside the loaded messages: the row still says what came after the reader's place. */
      const markAway = () => {
        marked = away
        readToEnd = false
        readTo = 0
        report({ _tag: 'Landed', seq: away })
        where()
      }
      // Only what the reader scrolled through is read: the arrow's glide to the end, or J, passes over messages.
      const read = () => {
        const line = divider()
        if (!byHand || readToEnd || marked === null || line === null) return
        const from = line.getBoundingClientRect().top
        const pane = scroller.getBoundingClientRect()
        if (pane.top - from > readTo) return
        readTo = Math.max(readTo, pane.bottom - from)
        // The column runs bottom-up: `scrollTop` is 0 at the newest message and negative above it.
        if (readTo < pane.bottom - from - scroller.scrollTop - nearEnd) return
        readToEnd = true
        report({ _tag: 'ReadToEnd' })
      }
      const onScroll = () => {
        where()
        read()
      }
      const onHand = () => {
        byHand = true
        read()
      }
      // A press or key outside the messages (the arrow, J, a command) moves the pane without reading it.
      const onPress = (event: Event) => {
        byHand = event.target instanceof Node && scroller.contains(event.target)
      }
      const visible = () => element.ownerDocument.visibilityState === 'visible' && element.ownerDocument.hasFocus()
      const grow = () => {
        const count = messageCount()
        if (count === counted || !visible()) return
        counted = count
        report({ _tag: 'Grew' })
      }
      const land = () => {
        if (landed || scroller.getAttribute('data-seen') !== 'read' || messageCount() === 0) return
        landed = true
        counted = messageCount()
        const line = divider()
        if (line !== null) return mark(line)
        if (away > 0) return markAway()
        report({ _tag: 'NothingNew' })
      }
      // Replies that came while the page was hidden draw a line later: the first one, or a newer one.
      const lateLine = () => {
        const line = divider()
        const place = line === null ? away : placeOf(line)
        if (place === 0 || place === marked) return false
        counted = messageCount()
        if (line === null) markAway()
        else mark(line)
        return true
      }
      const onMutation = () => {
        const moved = placeAway() !== away
        away = placeAway()
        if (!landed) return land()
        if (lateLine()) return
        if (moved) where()
        grow()
      }
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'j' || event.metaKey || event.ctrlKey || event.altKey || editable(event.target)) return
        const active = element.ownerDocument.activeElement
        const mine =
          active !== null && active !== element.ownerDocument.body
            ? panel.contains(active)
            : element.ownerDocument.querySelector('[data-thread-panel]') === panel
        if (mine) report({ _tag: 'PressedJump' })
      }

      const observer = new MutationObserver(onMutation)
      observer.observe(scroller, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-seen', 'data-seq', 'data-place-away'] })
      scroller.addEventListener('scroll', onScroll, { passive: true })
      scroller.addEventListener('wheel', onHand, { passive: true })
      scroller.addEventListener('touchmove', onHand, { passive: true })
      element.ownerDocument.addEventListener('pointerdown', onPress, true)
      element.ownerDocument.addEventListener('keydown', onPress, true)
      element.ownerDocument.addEventListener('keydown', onKey)
      element.ownerDocument.addEventListener('visibilitychange', grow)
      window.addEventListener('focus', grow)
      land()

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          observer.disconnect()
          scroller.removeEventListener('scroll', onScroll)
          scroller.removeEventListener('wheel', onHand)
          scroller.removeEventListener('touchmove', onHand)
          element.ownerDocument.removeEventListener('pointerdown', onPress, true)
          element.ownerDocument.removeEventListener('keydown', onPress, true)
          element.ownerDocument.removeEventListener('keydown', onKey)
          element.ownerDocument.removeEventListener('visibilitychange', grow)
          window.removeEventListener('focus', grow)
        }),
      )

      yield* changes.pipe(
        Stream.runForEach(next =>
          Effect.sync(() => {
            if (next.jump === null || next.jump.at === jumped) return
            jumped = next.jump.at
            toDivider()
          }),
        ),
      )
      return yield* Effect.never
    }),
  ),
)
