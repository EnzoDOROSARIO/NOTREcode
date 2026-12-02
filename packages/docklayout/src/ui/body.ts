import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { Option, Schema } from 'effect'
import type { UiContribution } from '../contracts.ts'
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
    onSome: decoded => ({ kind: decoded.kind, params: decoded.params }),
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

/** An item in a named slot: the contribution's own fields (`slot`, `id`, `title`, its icon and `before`/`after`/`rank`) plus its body. */
export interface SlotItem<R = never> extends Contributing<'SlotItem'> {
  readonly body: () => Promise<Body<R>>
}

export interface Registry<R = never> {
  readonly registerKind: (kind: PanelKind<R>) => () => void
  readonly registerSlotItem: (item: SlotItem<R>) => () => void
  readonly kinds: () => ReadonlyArray<PanelKind<R>>
  readonly kind: (id: string) => PanelKind<R> | undefined
  /** A slot's items, unordered: `orderContributions` (with the view) applies their `before`/`after`. */
  readonly slotItems: (slot: string) => ReadonlyArray<SlotItem<R>>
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
  /** A registration replaced: the body drawn now stays until the next one loaded (make-before-break). */
  const replaced = (key: string) => {
    if (bodies.has(key)) stale.add(key)
  }
  const removed = (key: string) => {
    bodies.delete(key)
    stale.delete(key)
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
    const loading = loader().then(
      body => {
        settle()
        // Registered again while this body loaded: the body to keep is the current registration's, or the layout
        // would count the key as loaded with nothing stored under it and draw its placeholder for good.
        if (loaderOf(key) !== loader) return load(key)
        bodies.set(key, body)
        stale.delete(key)
        return body
      },
      (error: unknown) => {
        settle()
        throw error
      },
    )
    pending.set(key, { loader, loading })
    return loading
  }
  return {
    registerKind: kind => {
      kinds.set(kind.id, kind)
      replaced(kind.id)
      changed()
      return () => {
        if (kinds.get(kind.id) !== kind) return
        kinds.delete(kind.id)
        removed(kind.id)
        changed()
      }
    },
    registerSlotItem: item => {
      const key = slotItemKey(item)
      items.set(key, item)
      replaced(key)
      changed()
      return () => {
        if (items.get(key) !== item) return
        items.delete(key)
        removed(key)
        changed()
      }
    },
    kinds: () => [...kinds.values()],
    kind: id => kinds.get(id),
    slotItems: slot => [...items.values()].filter(item => item.slot === slot),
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
