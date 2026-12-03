import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { Option, Schema } from 'effect'
import type { SlotCommand, UiContribution, ToolView } from '@maocode/runtime-contracts/ui'
import { Params, slotItemKey } from './params.ts'

/**
 * The page's registry of panel kinds and slot items: a kind or an item is data (id, title, icon, order) plus a lazy
 * loader for its body, so registering costs nothing until the layout draws it, and a body is an Effect UI component the
 * layout draws as a child. First-party views register here directly; third-party plugins arrive through
 * `ui.contributions` (`registerContributions` in `sources.ts`).
 */

export { Params, slotItemKey }

/** Layout navigation a body's event asks for (an island opening a thread). */
export interface PanelRequest {
  readonly kind: string
  readonly params: Params
  /** In a split beside the group the body is drawn in, instead of a tab of it. */
  readonly beside?: boolean
}

/**
 * A body: the `IslandModule` a plugin's Effect UI view already is, plus an optional way to turn one of its encoded
 * events into navigation. Without `panelRequest`, an `IslandEvents.OpenPanel` event opens its panel.
 */
export interface Body<R> extends IslandModule<unknown, R> {
  readonly panelRequest?: (event: Schema.Json) => PanelRequest | undefined
}

const decodeIslandEvent = Schema.decodeUnknownOption(IslandEvents)

export const panelRequestOf = <R>(body: Body<R>, event: Schema.Json): PanelRequest | undefined => {
  if (body.panelRequest !== undefined) return body.panelRequest(event)
  return Option.match(decodeIslandEvent(event), {
    onNone: () => undefined,
    onSome: decoded =>
      decoded.beside === true ? { kind: decoded.kind, params: decoded.params, beside: true } : { kind: decoded.kind, params: decoded.params },
  })
}

/**
 * A contribution as the registry holds it: the `ui.contributions` entry minus the tag saying which one it is and the
 * `source` saying where its code comes from, so a field added to the contract reaches the layout without a second list
 * here. `plugin` is the one field the registry relaxes: a first-party kind or item registers without one.
 */
type Contributing<Tag extends UiContribution['_tag']> = Omit<Extract<UiContribution, { readonly _tag: Tag }>, '_tag' | 'source' | 'plugin'> & {
  readonly plugin?: string
}

/**
 * A kind the layout draws: the contribution's own fields (`id`, `title`, its icon as a mask class the shell resolves,
 * `multiple`, `rail`) plus an instance key and the lazy body.
 */
export interface PanelKind<R = never> extends Contributing<'PanelKind'> {
  /**
   * Instances with the same key are the same panel (a thread by its id): opening it again focuses the open one.
   * `undefined`: this instance has no key, so opening it always makes a new panel.
   */
  readonly instanceKey?: (params: Params) => string | undefined
  /** Opt-in: the layout draws the body as a child component; without it the shell's `panelView` draws it. */
  readonly body?: () => Promise<Body<R>>
}

/**
 * An item in a named slot: the contribution's own fields (`slot`, `id`, `title`, its icon and `before`/`after`/`rank`)
 * plus its body, or the page command it runs (a `Command` source): the host draws a command item as its own control, so
 * the layout's own slots leave it out.
 */
export type SlotItem<R = never> = Contributing<'SlotItem'> &
  ({ readonly body: () => Promise<Body<R>>; readonly command?: undefined } | { readonly command: Omit<SlotCommand, '_tag'>; readonly body?: undefined })

export interface Registry<R = never> {
  readonly registerKind: (kind: PanelKind<R>) => () => void
  readonly registerSlotItem: (item: SlotItem<R>) => () => void
  readonly kinds: () => ReadonlyArray<PanelKind<R>>
  readonly kind: (id: string) => PanelKind<R> | undefined
  /** A slot's items, unordered: `orderContributions` (with the view) applies their `before`/`after`. */
  readonly slotItems: (slot: string) => ReadonlyArray<SlotItem<R>>
  /** How the timeline draws a tool's row (`ToolView`), registered by the plugin that owns the tool. */
  readonly registerToolView: (view: ToolView) => () => void
  readonly toolView: (tool: string) => ToolView | undefined
  /** Loads a kind's or a slot item's body once; concurrent calls share one load, a failed load is retried next time. */
  readonly load: (key: string) => Promise<Body<R> | undefined>
  /** The last body that loaded for the key: after a registration change, the previous one until its replacement loaded. */
  readonly loaded: (key: string) => Body<R> | undefined
  /** Whether the key was registered again since its body loaded, so `load` has a next body to make. */
  readonly stale: (key: string) => boolean
  /** Increments on every registration change; `subscribe` calls back after each. */
  readonly version: () => number
  readonly subscribe: (listener: () => void) => () => void
}

export const createRegistry = <R = never>(): Registry<R> => {
  const kinds = new Map<string, PanelKind<R>>()
  const items = new Map<string, SlotItem<R>>()
  const toolViews = new Map<string, ToolView>()
  const bodies = new Map<string, Body<R>>()
  const stale = new Set<string>()
  const pending = new Map<string, { readonly loader: () => Promise<Body<R>>; readonly loading: Promise<Body<R> | undefined> }>()
  const listeners = new Set<() => void>()
  let version = 0
  const changed = () => {
    version++
    for (const listener of listeners) listener()
  }
  const loaderOf = (key: string) => (key.startsWith('slot:') ? items.get(key)?.body : kinds.get(key)?.body)
  const register = <T>(registered: Map<string, T>, key: string, value: T) => {
    registered.set(key, value)
    // A registration replaced: the body drawn now stays until the next one loaded (make-before-break).
    if (bodies.has(key)) stale.add(key)
    changed()
    return () => {
      if (registered.get(key) !== value) return
      registered.delete(key)
      bodies.delete(key)
      stale.delete(key)
      changed()
    }
  }
  const load = (key: string): Promise<Body<R> | undefined> => {
    const ready = bodies.get(key)
    if (ready !== undefined && !stale.has(key)) return Promise.resolve(ready)
    const loader = loaderOf(key)
    if (loader === undefined) return Promise.resolve(undefined)
    const running = pending.get(key)
    if (running?.loader === loader) return running.loading
    const settle = () => {
      if (pending.get(key)?.loader === loader) pending.delete(key)
    }
    const loading = loader()
      .finally(settle)
      .then(body => {
        // Registered again while this body loaded: the body to keep is the current registration's, or the layout
        // would count the key as loaded with nothing stored under it and draw its placeholder for good.
        if (loaderOf(key) !== loader) return load(key)
        bodies.set(key, body)
        stale.delete(key)
        return body
      })
    pending.set(key, { loader, loading })
    return loading
  }
  return {
    registerKind: kind => register(kinds, kind.id, kind),
    registerSlotItem: item => register(items, slotItemKey(item), item),
    kinds: () => [...kinds.values()],
    kind: id => kinds.get(id),
    slotItems: slot => [...items.values()].filter(item => item.slot === slot),
    // A view has no body to load: registering it again replaces the data, and the rows draw it on their next pass.
    registerToolView: view => register(toolViews, view.tool, view),
    toolView: tool => toolViews.get(tool),
    load,
    loaded: key => bodies.get(key),
    stale: key => stale.has(key),
    version: () => version,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
