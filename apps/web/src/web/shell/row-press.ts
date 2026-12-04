import type { RowKind } from '@maocode/runtime-contracts/ui'
import { Duration, Effect, Stream } from 'effect'
import type { RowObject } from '../views/row-object.ts'

/**
 * Which object a focused or pressed list row stands for, from the row kinds plugins declare (`RowKind`): the row carries
 * its id in the kind's attribute, so no view writes code for its action panel. A chunk of its own, fetched as the page
 * subscribes: the entry pays for neither the lookup nor the long press, so it imports nothing of the shell's.
 */

/** What the page passes in: the kinds plugins declare now, and its own test for a text field (whose keys are its own). */
export interface RowLookup {
  readonly kinds: () => ReadonlyArray<RowKind>
  readonly editable: (target: EventTarget | null) => boolean
}

/** A row a long press landed on, and the control it pressed (the palette gives the focus back to it). */
export interface RowPressed {
  readonly row: RowObject
  readonly from: string
}

const labelOf = (row: Element, kind: RowKind): string => {
  const element = (kind.labelPart === undefined ? null : row.querySelector(`[data-part="${kind.labelPart}"]`)) ?? row
  const text = element instanceof HTMLElement ? element.innerText : (element.textContent ?? '')
  const first = text.split('\n').find(line => line.trim() !== '') ?? ''
  return first.trim().slice(0, 80)
}

const idOf = (element: Element, kind: RowKind): string | undefined => {
  const value = element.getAttribute(kind.attribute)
  if (value === null) return undefined
  const prefix = kind.prefix ?? ''
  if (!value.startsWith(prefix) || value.length === prefix.length) return undefined
  return value.slice(prefix.length)
}

/** The innermost row around `target` that one of the kinds names; never for a text field. */
export const rowAt = (lookup: RowLookup, target: EventTarget | null): RowObject | undefined => {
  if (!(target instanceof Element) || lookup.editable(target)) return undefined
  const kinds = lookup.kinds()
  for (let at: Element | null = target; at !== null; at = at.parentElement)
    for (const kind of kinds) {
      const id = idOf(at, kind)
      if (id !== undefined) return { kind: kind.kind, id, label: labelOf(at, kind) }
    }
  return undefined
}

/** How long a finger rests on a row before its actions open, and how far it may drift: iOS's context menu timing. */
const longPressMs = 500
const longPressSlop = 10

/** The press a long press turned into is not also a tap: the click (and Android's menu) that follow it are dropped. */
const swallowRelease = () => {
  const swallow = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener('click', swallow, { capture: true, once: true })
  document.addEventListener('contextmenu', swallow, { capture: true, once: true })
  globalThis.setTimeout(() => {
    document.removeEventListener('click', swallow, { capture: true })
    document.removeEventListener('contextmenu', swallow, { capture: true })
  }, 1_000)
}

/**
 * A finger resting on a row a plugin's `RowKind` names opens its actions as a sheet (Mod+. has no key on a phone): the
 * phone's long press, as iOS opens a list row's menu. A lift, a cancel or a drag past the slop before then is a tap or
 * a scroll, left to the row.
 */
export const longPress = (lookup: RowLookup): Stream.Stream<RowPressed> =>
  Stream.fromEventListener<PointerEvent>(document, 'pointerdown').pipe(
    Stream.switchMap(start => {
      const row = start.pointerType === 'touch' ? rowAt(lookup, start.target) : undefined
      if (row === undefined) return Stream.empty
      const released = Stream.mergeAll(
        [
          Stream.fromEventListener<PointerEvent>(document, 'pointerup'),
          Stream.fromEventListener<PointerEvent>(document, 'pointercancel'),
          Stream.fromEventListener<PointerEvent>(document, 'pointermove').pipe(
            Stream.filter(move => Math.hypot(move.clientX - start.clientX, move.clientY - start.clientY) > longPressSlop),
          ),
        ],
        { concurrency: 'unbounded' },
      ).pipe(Stream.runHead, Effect.as(false))
      const held = Effect.sleep(Duration.millis(longPressMs)).pipe(Effect.as(true))
      const from = start.target instanceof HTMLElement ? start.target.id : ''
      return Stream.fromEffect(Effect.raceFirst(held, released)).pipe(
        Stream.flatMap(fired => (fired ? Stream.make({ row, from }) : Stream.empty)),
        Stream.tap(() => Effect.sync(swallowRelease)),
      )
    }),
  )
