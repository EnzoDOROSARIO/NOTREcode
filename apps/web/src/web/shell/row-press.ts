import type { RowKind } from '@notrecode/runtime-contracts/ui'
import { Duration, Effect, Queue, Stream } from 'effect'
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

/** The pointer events a press reads, on one queue in arrival order; listening starts with the stream, before any press. */
const pointerTypes = ['pointerdown', 'pointerup', 'pointercancel', 'pointermove'] as const
const pointerEvents = Stream.callback<PointerEvent>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const offer = (event: PointerEvent) => Queue.offerUnsafe(queue, event)
      for (const type of pointerTypes) document.addEventListener(type, offer)
      return offer
    }),
    offer => Effect.sync(() => pointerTypes.forEach(type => document.removeEventListener(type, offer))),
  ),
)

/** What a held finger opens a menu on: a phone switcher tab, a rail view or a rail folder (the docklayout's attributes). */
export type MenuTarget =
  | { readonly _tag: 'Switch'; readonly panel: string }
  | { readonly _tag: 'RailTab'; readonly panel: string }
  | { readonly _tag: 'RailFolder'; readonly folder: string }

const menuTargetAt = (target: EventTarget | null): MenuTarget | undefined => {
  if (!(target instanceof Element)) return undefined
  const item = target.closest('[data-wb-switch], [data-wb-rail-item]')
  if (item === null) return undefined
  const panel = item.getAttribute('data-wb-switch')
  if (panel !== null) return { _tag: 'Switch', panel }
  const folder = item.getAttribute('data-wb-rail-folder')
  if (folder !== null) return { _tag: 'RailFolder', folder }
  const railPanel = item.getAttribute('data-wb-rail-item')
  return railPanel === null ? undefined : { _tag: 'RailTab', panel: railPanel }
}

/**
 * A finger resting on what `at` names, past the hold and within the slop: a lift, a cancel or a drag past the slop before
 * then is a tap or a scroll, left to the element. The release listeners exist before the press: a lift in the same
 * moment as the touch still ends it.
 */
const heldOn = <A>(at: (target: EventTarget | null) => A | undefined): Stream.Stream<{ readonly target: A; readonly from: string }> =>
  Stream.suspend(() => {
    let start: PointerEvent | undefined
    const ends = (event: PointerEvent) => {
      if (event.type === 'pointerdown') {
        start = event
        return true
      }
      if (start === undefined) return false
      if (event.type === 'pointermove' && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) <= longPressSlop) return false
      start = undefined
      return true
    }
    return pointerEvents.pipe(
      Stream.filter(ends),
      Stream.switchMap(event => {
        const target = event.type === 'pointerdown' && event.pointerType === 'touch' ? at(event.target) : undefined
        if (target === undefined) return Stream.empty
        const from = event.target instanceof HTMLElement ? event.target.id : ''
        return Stream.fromEffect(Effect.sleep(Duration.millis(longPressMs))).pipe(
          Stream.map(() => ({ target, from })),
          Stream.tap(() => Effect.sync(swallowRelease)),
        )
      }),
    )
  })

/** A finger resting on a row a plugin's `RowKind` names opens its actions as a sheet (Mod+. has no key on a phone), as iOS opens a list row's menu. */
export const longPress = (lookup: RowLookup): Stream.Stream<RowPressed> =>
  heldOn(target => rowAt(lookup, target)).pipe(Stream.map(pressed => ({ row: pressed.target, from: pressed.from })))

/**
 * A finger resting on a phone switcher tab or a rail item opens the menu its right click opens (Rename, Pin, Close…), as
 * iOS's and Android's tab switchers do: iOS Safari never fires `contextmenu` on a long press.
 */
export const menuLongPress: Stream.Stream<MenuTarget> = heldOn(menuTargetAt).pipe(Stream.map(pressed => pressed.target))
