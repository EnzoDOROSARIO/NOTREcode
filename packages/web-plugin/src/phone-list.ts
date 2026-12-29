import { Component, Mount } from '@effect/ui'
import { Effect, Schema, Stream } from 'effect'
import { pageSettings } from './page-settings.ts'
import { ScrollPlace } from './scroll-place.ts'

/** Change the order of whole groups and their rows together, including the order walked by the keyboard. */
export const phoneRows = <A>(rows: ReadonlyArray<A>, bottom: boolean) => bottom ? rows.toReversed() : rows

export const phoneListOrder = Stream.suspend(() => {
  const media = globalThis.matchMedia?.('(max-width: 767px)')
  if (!media) return Stream.make(false)
  const widths = Stream.concat(Stream.make(media.matches), Stream.fromEventListener<Event>(media, 'change').pipe(Stream.map(() => media.matches)))
  return Stream.zipLatest(widths, pageSettings.of().follow(['web.newestAtBottom'])).pipe(
    Stream.map(([phone, [setting]]) => phone && setting !== false),
  )
})

/**
 * Follow the newest edge until a person scrolls away. Like the timeline, measure the same row on both sides
 * of a change and move only by the distance the browser left over. A keyed row may get a new DOM node.
 */
export const KeepListPlace = Mount.make(
  'KeepListPlace',
  { args: { bottom: Schema.Boolean, attribute: Schema.String, scope: Schema.String } },
  (box: HTMLElement, initial, changes) => Effect.gen(function* () {
    let order = initial
    // A bounded result window can drop its first row on refresh. Keep the other visible rows too.
    const anchors = new Map<string, number>()
    const rows = () => box.querySelectorAll('[' + order.attribute + ']')
    const remember = () => {
      anchors.clear()
      if (!order.bottom || box.scrollHeight - box.clientHeight - box.scrollTop <= 1) return
      const bounds = box.getBoundingClientRect()
      for (const row of rows()) {
        const rect = row.getBoundingClientRect()
        if (rect.top >= bounds.bottom) break
        const key = row.getAttribute(order.attribute)
        if (key !== null && rect.bottom > bounds.top && rect.height) anchors.set(key, rect.top - bounds.top)
      }
    }
    const restore = () => {
      if (!order.bottom || !box.clientHeight) return
      if (anchors.size === 0) ScrollPlace.to(box, box.scrollHeight)
      else {
        for (const row of rows()) {
          const top = anchors.get(row.getAttribute(order.attribute) ?? '')
          if (top === undefined) continue
          const delta = row.getBoundingClientRect().top - box.getBoundingClientRect().top - top
          if (Math.abs(delta) > 0.5) ScrollPlace.by(box, delta)
          break
        }
      }
      remember()
    }
    const observer = new MutationObserver(restore)
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(restore)
    const stop = () => {
      observer.disconnect()
      sizes?.disconnect()
      box.removeEventListener('scroll', remember)
    }
    const start = () => {
      observer.observe(box, { childList: true, subtree: true })
      sizes?.observe(box)
      box.addEventListener('scroll', remember)
      restore()
    }
    yield* Effect.addFinalizer(() => Effect.sync(stop))
    if (order.bottom) start()
    yield* Stream.runForEach(changes, next => Effect.sync(() => {
      if (next.bottom === order.bottom && next.scope === order.scope) return
      stop()
      anchors.clear()
      if (order.bottom && !next.bottom) ScrollPlace.to(box, 0)
      order = next
      if (order.bottom) start()
    }))
    return Component.noop
  }),
)
