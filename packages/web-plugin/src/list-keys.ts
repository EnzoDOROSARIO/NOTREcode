import { Component, Mount } from '@effect/ui'
import { ListNavigation } from '@effect/ui-kit'
import { Effect, Schema } from 'effect'
import { KeyboardList } from './keyboard-list.ts'

/** Whether a focused row handles Enter/Space itself (a native control or a Link-bound row). */
const selfActivating = (row: HTMLElement) =>
  row.matches('button, a[href], input, select, textarea, summary, [contenteditable="true"]') || row.getAttribute('role') === 'link'

/** The live listener set of each list: mounting the same list again replaces it, so none doubles up. */
const attached = new WeakMap<HTMLElement, () => void>()

/** Documents whose delegated list keyboard is already installed. */
const watched = new WeakSet<Document>()

const rowSelector = '[data-list-row]'
const listSelector = '[data-list]'

const rowsOf = (list: HTMLElement, selector: string) =>
  [...list.querySelectorAll<HTMLElement>(selector)].filter(item => item.getClientRects().length > 0 && !item.matches(':disabled'))

const layoutOf = (items: ReadonlyArray<HTMLElement>, orientation: 'vertical' | 'horizontal' | 'both' | undefined) => {
  if (orientation !== undefined) return orientation
  const boxes = items.map(item => item.getBoundingClientRect())
  const first = boxes[0]
  return first !== undefined && boxes.some(box => Math.abs(box.left - first.left) > 2) ? 'both' : 'vertical'
}

const forwardOf = (key: string, dx: number, dy: number): boolean => {
  if (key === 'ArrowDown') return dy > 1
  if (key === 'ArrowUp') return dy < -1
  if (key === 'ArrowRight') return dx > 1
  return dx < -1
}

const nearestInDirection = (items: ReadonlyArray<HTMLElement>, from: HTMLElement, key: string): HTMLElement | undefined => {
  const box = from.getBoundingClientRect()
  const fromX = box.left + box.width / 2
  const fromY = box.top + box.height / 2
  const best = items
    .filter(item => item !== from)
    .map(item => ({ item, rect: item.getBoundingClientRect() }))
    .map(({ item, rect }) => {
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      const dx = x - fromX
      const dy = y - fromY
      const distance = Math.hypot(dx, dy)
      const forward = forwardOf(key, dx, dy)
      const along = key === 'ArrowDown' || key === 'ArrowUp' ? Math.abs(dx) : Math.abs(dy)
      return { item, forward, distance, along }
    })
    .filter(candidate => candidate.forward)
    .toSorted((left, right) => left.along - right.along || left.distance - right.distance)
  return best[0]?.item
}

const moveRow = (
  items: ReadonlyArray<HTMLElement>,
  from: HTMLElement,
  key: string,
  options: { readonly orientation?: 'vertical' | 'horizontal' | 'both' | undefined; readonly loop?: boolean | undefined },
): HTMLElement | undefined => {
  const at = items.indexOf(from)
  if (at === -1) return undefined
  const last = items.length - 1
  if (key === 'Home') return items[0]
  if (key === 'End') return items[last]
  const orientation = layoutOf(items, options.orientation)
  if (orientation === 'both') {
    const near = nearestInDirection(items, from, key)
    if (near !== undefined) return near
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const index = ListNavigation.target(key, { at, last, loop: options.loop === true ? 'wrap' : 'none' })
      return index === undefined ? undefined : items[index]
    }
    return undefined
  }
  const vertical = orientation === 'vertical'
  const valid = vertical ? key === 'ArrowDown' || key === 'ArrowUp' : key === 'ArrowLeft' || key === 'ArrowRight'
  if (!valid) return undefined
  const index = ListNavigation.target(key, { at, last, orientation, loop: options.loop === true ? 'wrap' : 'none' })
  return index === undefined ? undefined : items[index]
}

/** The one row that holds a list's Tab stop: the first candidate still drawn, else the first row. */
const rovingChoice = <T>(rows: ReadonlyArray<T>, ...candidates: ReadonlyArray<T | undefined>): T | undefined => {
  for (const candidate of candidates) if (candidate !== undefined && rows.includes(candidate)) return candidate
  return rows[0]
}

const syncRoving = (list: HTMLElement, selector: string, preferred?: HTMLElement) => {
  const items = rowsOf(list, selector)
  if (items.length === 0) return
  const focused = list.ownerDocument.activeElement
  const active = rovingChoice(
    items,
    preferred,
    focused instanceof HTMLElement ? focused : undefined,
    items.find(item => item.getAttribute('tabindex') === '0'),
  )
  for (const item of items) item.setAttribute('tabindex', item === active ? '0' : '-1')
}

const keyIntent = (
  event: KeyboardEvent,
  list: HTMLElement,
  selector: string,
  options: {
    readonly orientation?: 'vertical' | 'horizontal' | 'both' | undefined
    readonly loop?: boolean | undefined
    readonly roving?: boolean | undefined
  },
) => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (!(event.target instanceof HTMLElement) || !event.target.matches(selector)) return
  const from = event.target
  if (event.key === 'Enter' || event.key === ' ') {
    if (selfActivating(from)) return
    event.preventDefault()
    from.click()
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const next = moveRow(rowsOf(list, selector), from, event.key, options)
  if (next === undefined) return
  event.preventDefault()
  if (options.roving === true) syncRoving(list, selector, next)
  next.focus({ preventScroll: true })
  KeyboardList.reveal(next)
}

/** Shared listener setup with cleanup; `roving` also maintains one Tab stop and tracks row changes. */
const attach = (input: {
  readonly list: HTMLElement
  readonly selector: string
  readonly orientation?: 'vertical' | 'horizontal' | 'both' | undefined
  readonly roving?: boolean | undefined
  readonly loop?: boolean | undefined
  readonly observer?: MutationObserver | undefined
}) => {
  const onKeyDown = (event: KeyboardEvent) => keyIntent(event, input.list, input.selector, input)
  const onFocusIn = (event: FocusEvent) => {
    if (input.roving === true && event.target instanceof HTMLElement && event.target.matches(input.selector))
      syncRoving(input.list, input.selector, event.target)
  }
  if (input.roving === true) syncRoving(input.list, input.selector)
  input.list.addEventListener('keydown', onKeyDown)
  input.list.addEventListener('focusin', onFocusIn)
  const observer = input.observer ?? (input.roving === true ? new MutationObserver(() => syncRoving(input.list, input.selector)) : undefined)
  observer?.observe(input.list, { childList: true, subtree: true })
  return () => {
    input.list.removeEventListener('keydown', onKeyDown)
    input.list.removeEventListener('focusin', onFocusIn)
    observer?.disconnect()
  }
}

/**
 * One keyboard model for every list and grid: rows hold the focus, one row is the list's Tab stop (the roving tabindex),
 * ArrowUp/ArrowDown/ArrowLeft/ArrowRight move through it (a grid by its visual columns, a list by its order), Home/End
 * jump to the ends and Enter/Space activate a non-native row. Kept apart from `keyboard-list.ts` so the palette's boot
 * path skips it.
 */
export class ListKeys {
  /** The row that holds a list's Tab stop: `wanted` while it is drawn, else `fallback` while drawn, else the first row. */
  static readonly rovingRow = <T>(rows: ReadonlyArray<T>, wanted: T, fallback: T | undefined): T | undefined => rovingChoice(rows, wanted, fallback)

  /** Wires arrow, Home/End and Enter/Space navigation onto a list; `roving` also keeps one Tab stop. */
  static readonly navigate = (input: {
    readonly list: HTMLElement
    readonly row: string
    readonly orientation?: 'vertical' | 'horizontal' | 'both' | undefined
    readonly roving?: boolean | undefined
    readonly loop?: boolean | undefined
  }) =>
    Effect.sync(() => {
      attached.get(input.list)?.()
      const cleanup = attach({ ...input, selector: input.row })
      attached.set(input.list, cleanup)
      return Component.noop
    })

  /**
   * Delegated list keyboard for the whole page: any `[data-list]` container's `[data-list-row]` rows get arrows,
   * Home/End, Enter/Space and one roving Tab stop, including rows a plugin renders later. One document listener set,
   * shared by every list, instead of a mount per component.
   */
  static readonly watch = (document: Document) => {
    if (watched.has(document)) return
    watched.add(document)
    document.addEventListener('keydown', event => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const row = target?.closest<HTMLElement>(rowSelector)
      const list = row?.closest<HTMLElement>(listSelector)
      if (row === null || list === null || list === undefined) return
      keyIntent(event, list, rowSelector, { roving: true })
    })
    document.addEventListener('focusin', event => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(rowSelector)) return
      const list = event.target.closest<HTMLElement>(listSelector)
      if (list !== null) syncRoving(list, rowSelector, event.target)
    })
    const syncAll = () => {
      for (const list of document.querySelectorAll<HTMLElement>(listSelector)) syncRoving(list, rowSelector)
    }
    syncAll()
    let scheduled = false
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      const frame = () => {
        scheduled = false
        syncAll()
      }
      if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(frame)
      else globalThis.setTimeout(frame, 0)
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true })
  }
}

/** The shared list/grid keyboard helper: arrows, Home/End, Enter/Space and one roving Tab stop per list. */
export const NavigateListRows = Mount.make('NavigateListRows', { args: { row: Schema.String } }, (list: HTMLElement, { row }) =>
  ListKeys.navigate({ list, row, roving: true }),
)
