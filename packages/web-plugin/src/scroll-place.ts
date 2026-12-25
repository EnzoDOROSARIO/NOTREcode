/**
 * Every scroll the page writes itself in a box whose text is kept in place (a thread). The one who keeps it counts from
 * where it last measured, and the browser tells of a scroll only in the next frame: a page that lands before that frame
 * would undo the scroll, or make up for it twice. So the box is told at once, with the same `scroll` event.
 */
export class ScrollPlace {
  static readonly to = (box: Element, top: number): void => {
    ScrollPlace.told(box, () => {
      box.scrollTop = top
    })
  }

  static readonly by = (box: Element, top: number): void => {
    ScrollPlace.told(box, () => box.scrollBy({ top, behavior: 'instant' }))
  }

  /**
   * The event that says the reader was sent somewhere (a jump, "Newest"), whoever asked: a person's press, an agent's command
   * or a script, which come with no wheel, touch or key. Whatever still holds the box at a place lets go of it.
   */
  static readonly sentEvent = 'notrecode-reader-sent'

  /** Tells the boxes around `from`, itself included, that the reader was sent somewhere. */
  static readonly sent = (from: Element): void => {
    from.dispatchEvent(new Event(ScrollPlace.sentEvent, { bubbles: true }))
  }

  /** Sends the reader to `row` in the box it is read in; a smooth scroll tells of itself, frame by frame. */
  static readonly show = (row: Element, options: ScrollIntoViewOptions): void => {
    ScrollPlace.sent(row)
    const box = ScrollPlace.boxOf(row)
    if (box === null) row.scrollIntoView(options)
    else ScrollPlace.told(box, () => row.scrollIntoView(options))
  }

  /**
   * Chromium (measured on 159) reads a wheel turn or a finger's move that came in just before rows are drawn above the reader
   * against the new height, in a box that scrolls from its end: the text moves by all that was drawn. Safari (27.2) and
   * Firefox (159) do not, and there an offset written meanwhile swallows the turn. Chrome on an iPhone is Safari's engine and
   * says `CriOS/`.
   */
  static readonly leaps = (): boolean => /Chrome\//u.test(globalThis.navigator?.userAgent ?? '')

  /**
   * Keeps the offset where the browser leaps (`leaps`): written in the task that drew the rows, it holds. The same value
   * again is no write, hence the pixel there and back; nothing is painted between the two. At the end itself there is nothing
   * to keep.
   */
  static readonly pin = (box: Element): void => {
    const top = box.scrollTop
    if (top > -1) return
    box.scrollTop = top + 1
    box.scrollTop = top
  }

  /** The nearest box around `row` that scrolls up and down. */
  static readonly boxOf = (row: Element): HTMLElement | null => {
    for (let box = row.parentElement; box !== null; box = box.parentElement) {
      if (/auto|scroll/u.test(getComputedStyle(box).overflowY)) return box
    }
    return null
  }

  private static readonly told = (box: Element, move: () => void): void => {
    const from = box.scrollTop
    move()
    if (box.scrollTop !== from) box.dispatchEvent(new Event('scroll'))
  }
}
