import { css } from '@notrecode/design/css'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema, Stream } from 'effect'
import { dockRegion, inspectMode } from '../contracts.ts'
import type { SlotNode } from '../slot-tree.ts'

/**
 * What the picker and the Inspect panel both read off the page: the slot item wrappers the shell draws
 * (`data-ui-region` / `data-ui-item`), their boxes, who owns each item id, and the mode.
 */

export const Rect = Schema.Struct({ left: Schema.Number, top: Schema.Number, width: Schema.Number, height: Schema.Number })
export type Rect = typeof Rect.Type

/** The Inspect panel's root: a press inside it never picks. */
const panelPart = 'inspect-panel'
const selfItem = 'inspect.panel'

/**
 * A slot item, else the dock's panel body (`dockRegion`): a body names the kind it draws (`data-wb-kind`), so a press that
 * lands in no slot item still answers with the panel kind and the plugin that declares it, as a devtools picker answers
 * anywhere.
 */
const pickable = '[data-ui-item], [data-wb-kind]'

/** The id a pickable element names: its slot item id, or the kind of the panel body it is. */
const itemIdOf = (element: Element) => element.getAttribute('data-ui-item') ?? element.getAttribute('data-wb-kind')

/** Every slot item wrapper and panel body of the page in document order, the inspector's own and the panel's left out. */
const wrappers = () =>
  [...document.querySelectorAll(pickable)].filter(
    element =>
      element.getAttribute('data-ui-item') !== selfItem &&
      element.getAttribute('data-wb-kind') !== 'inspect' &&
      element.closest(`[data-part="${panelPart}"]`) === null,
  )

/** The boxes an element draws: its own, or, for a `display: contents` wrapper or island host, its children's. */
const boxesOf = (element: Element, depth: number): ReadonlyArray<DOMRect> => {
  const box = element.getBoundingClientRect()
  if (box.width > 0 || box.height > 0) return [box]
  return depth === 0 ? [] : [...element.children].flatMap(child => boxesOf(child, depth - 1))
}

/** A wrapper is `display: contents` and has no box: its box is the union of what it draws. */
const boxOf = (wrapper: Element): Rect | null => {
  const own = wrapper.getBoundingClientRect()
  if (wrapper.hasAttribute('data-wb-kind') && own.width > 0 && own.height > 0) return { left: own.left, top: own.top, width: own.width, height: own.height }
  const boxes = [...wrapper.children].flatMap(child => boxesOf(child, 4))
  if (boxes.length === 0) return null
  const left = Math.min(...boxes.map(box => box.left))
  const top = Math.min(...boxes.map(box => box.top))
  return { left, top, width: Math.max(...boxes.map(box => box.right)) - left, height: Math.max(...boxes.map(box => box.bottom)) - top }
}

const regionOf = (wrapper: Element) =>
  wrapper.hasAttribute('data-wb-kind') ? dockRegion : (wrapper.parentElement?.closest('[data-ui-region]')?.getAttribute('data-ui-region') ?? null)

/** The page's slot tree, read from the region and item wrappers the shell draws. */
const readTree = (all: ReadonlyArray<Element>): ReadonlyArray<SlotNode> =>
  all.flatMap((wrapper, id) => {
    const regionId = regionOf(wrapper)
    const itemId = itemIdOf(wrapper)
    if (regionId === null || itemId === null) return []
    const outer = wrapper.parentElement?.closest(pickable)
    const parent = outer === null || outer === undefined ? -1 : all.indexOf(outer)
    return [{ id, regionId, itemId, parent: parent === -1 ? null : parent }]
  })

/** The slot item wrapper, else the panel body, under a pointer; never one inside the Inspect panel. */
const wrapperAt = (target: EventTarget | null) => {
  if (!(target instanceof Element) || target.closest(`[data-part="${panelPart}"]`) !== null) return undefined
  const wrapper = target.closest(pickable)
  if (wrapper === null || wrapper.getAttribute('data-ui-item') === selfItem || wrapper.getAttribute('data-wb-kind') === 'inspect') return undefined
  return wrapper
}

/**
 * Where a picked item is, as the panel's params say it: its region, its id and which of the wrappers drawing that pair
 * it is (two panels can draw the same region). Document positions shift once the dock opens; this does not.
 */
export const Target = Schema.Struct({ regionId: Schema.String, itemId: Schema.String, nth: Schema.Number })
export type Target = typeof Target.Type

const targetOf = (wrapper: Element): Target | null => {
  const regionId = regionOf(wrapper)
  const itemId = itemIdOf(wrapper)
  if (regionId === null || itemId === null) return null
  const nth = wrappers()
    .filter(each => itemIdOf(each) === itemId && regionOf(each) === regionId)
    .indexOf(wrapper)
  return { regionId, itemId, nth: Math.max(0, nth) }
}

/** The tree node a target names now, or `undefined` once it left the page. */
const findTarget = (tree: ReadonlyArray<SlotNode>, target: Target) =>
  tree.filter(node => node.regionId === target.regionId && node.itemId === target.itemId)[target.nth]

/**
 * Which plugin owns each slot item id and each panel kind (`dock:<kind>`), for the labels; nothing when the page cannot
 * say.
 */
const Owned = Schema.Struct({ _tag: Schema.Literals(['SlotItem', 'PanelKind']), id: Schema.String, plugin: Schema.String })
const decodeOwned = Schema.decodeUnknownOption(Owned)
const decodeEntries = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))

const readOwners = KernelClient.use(client =>
  client.invokeById('ui.contributions', {}).pipe(
    Effect.map(answer => {
      const entries = decodeEntries(answer)
      const owned = (entries._tag === 'Some' ? entries.value : []).flatMap(entry => {
        const item = decodeOwned(entry)
        if (item._tag === 'None') return []
        return [[item.value._tag === 'PanelKind' ? `${dockRegion}:${item.value.id}` : item.value.id, item.value.plugin] as const]
      })
      return Object.fromEntries(owned)
    }),
    Effect.catch(() => Effect.succeed<Record<string, string>>({})),
  ),
)

/** A shell item, or a panel kind no plugin declares (the thread, Settings), is the shell's own. */
const ownerOf = (owners: Readonly<Record<string, string>>, target: { readonly regionId: string; readonly itemId: string }) => {
  if (target.regionId === dockRegion) return owners[`${dockRegion}:${target.itemId}`] ?? 'shell'
  return target.itemId.startsWith('core:') ? 'shell' : (owners[target.itemId] ?? '?')
}

/** The mode as the plugin's config says, read again on every generation (a `config.set` swaps one in). */
const modeChanges = Stream.unwrap(
  KernelClient.use(client =>
    Effect.succeed(
      Stream.concat(Stream.make(0), client.generations).pipe(
        Stream.mapEffect(() => client.invoke(inspectMode, {}).pipe(Effect.map(answer => answer.outlines))),
      ),
    ),
  ),
).pipe(Stream.catchCause(() => Stream.empty))

const boxStyles = {
  box: css.class({
    position: 'fixed',
    zIndex: 59,
    pointerEvents: 'none',
    boxSizing: 'border-box',
    borderRadius: 'sm',
    left: 'var(--inspect-left)',
    top: 'var(--inspect-top)',
    width: 'var(--inspect-width)',
    height: 'var(--inspect-height)',
  }),
  hoverBox: css.class({
    outline: '1px solid',
    outlineColor: 'accent',
    $raw: { backgroundColor: 'color-mix(in srgb, var(--notre-color-accent) 10%, transparent)' },
  }),
  pinnedBox: css.class({ outline: '2px solid', outlineColor: 'accent', outlineOffset: '1px' }),
}

const boxStyle = (rect: Rect) => ({
  '--inspect-left': `${Math.round(rect.left)}px`,
  '--inspect-top': `${Math.round(rect.top)}px`,
  '--inspect-width': `${Math.round(rect.width)}px`,
  '--inspect-height': `${Math.round(rect.height)}px`,
})

/** The page reads the picker and the Inspect panel share. */
export class PageSlots {
  static readonly panelPart = panelPart
  static readonly dockRegion = dockRegion
  static readonly wrappers = wrappers
  static readonly boxOf = boxOf
  static readonly regionOf = regionOf
  static readonly readTree = readTree
  static readonly wrapperAt = wrapperAt
  static readonly targetOf = targetOf
  static readonly findTarget = findTarget
  static readonly readOwners = readOwners
  static readonly ownerOf = ownerOf
  static readonly modeChanges = modeChanges
  static readonly boxStyles = boxStyles
  static readonly boxStyle = boxStyle
}
