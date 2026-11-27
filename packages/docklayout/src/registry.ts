import { type Option, Schema } from 'effect'
import type { Command } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'

/**
 * The page's registry of panel kinds and slot items. A kind or an item is data (id, title, icon, order) plus a lazy
 * loader for its body, so registering costs nothing until the layout draws it. First-party views register
 * here directly; third-party plugins arrive through `ui.contributions` (`registerContributions` in `sources.ts`).
 */

export const Params = Schema.Record(Schema.String, Schema.Json)
export type Params = typeof Params.Type

/** A hosted body with its types closed over, so one registry holds bodies of different kinds without casts. */
export interface Body<R> {
  /** A fresh instance's State and the Commands it starts with (a module loading its data), run once when it is first drawn. */
  readonly init: (input: unknown) => Option.Option<{ readonly state: unknown; readonly commands: ReadonlyArray<Command.Command<unknown, never, R>> }>
  readonly decodeState: (stored: unknown) => Option.Option<unknown>
  readonly encodeState: (state: unknown) => Option.Option<Schema.Json>
  readonly update: (
    state: unknown,
    message: unknown,
    input: unknown,
  ) => Option.Option<{ readonly state: unknown; readonly commands: ReadonlyArray<Command.Command<unknown, never, R>> }>
  /** A body may turn one of its validated events into layout navigation; every other message comes back unchanged. */
  readonly panelRequest?: (message: Schema.Json) => { readonly kind: string; readonly params: Params } | undefined
  readonly view: <ParentMessage>(options: {
    readonly state: unknown
    readonly input: unknown
    readonly slotId: string
    readonly h: HtmlBuilder<ParentMessage>
    readonly wrap: (message: unknown) => ParentMessage
  }) => Html
}

export interface PanelKind<R = never> {
  readonly id: string
  readonly title: string
  /** Draws the kind's icon before its title (the shell's icon set); inert markup, no handlers. */
  readonly icon?: <Message>(h: HtmlBuilder<Message>) => Html
  /** `false`: at most one instance; opening it again focuses the open one. Default true. */
  readonly multiple?: boolean
  /**
   * Instances with the same key are the same panel (a thread by its id): opening it again focuses the open one.
   * `undefined`: this instance has no key, so opening it always makes a new panel.
   */
  readonly instanceKey?: (params: Params) => string | undefined
  /** The plugin that contributed the kind; first-party kinds may omit it. */
  readonly plugin?: string
  /** Opt-in: the layout hosts the body and keeps each instance's State; without it the shell's `panelView` draws it. */
  readonly body?: () => Promise<Body<R>>
}

export interface SlotItem<R = never> {
  readonly slot: string
  readonly id: string
  readonly title?: string
  readonly icon?: <Message>(h: HtmlBuilder<Message>) => Html
  readonly plugin?: string
  readonly before?: ReadonlyArray<string>
  readonly after?: ReadonlyArray<string>
  readonly rank?: number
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
  readonly loaded: (key: string) => Body<R> | undefined
  /** Increments on every registration change; `subscribe` calls back after each. */
  readonly version: () => number
  readonly subscribe: (listener: () => void) => () => void
}

/** The key a slot item's body is loaded and its state stored under, distinct from any kind id. */
export const slotItemKey = (item: { readonly slot: string; readonly id: string }) => `slot:${item.slot}/${item.id}`

export const createRegistry = <R = never>(): Registry<R> => {
  const kinds = new Map<string, PanelKind<R>>()
  const items = new Map<string, SlotItem<R>>()
  const bodies = new Map<string, Body<R>>()
  const pending = new Map<string, Promise<Body<R> | undefined>>()
  const listeners = new Set<() => void>()
  let version = 0
  const changed = () => {
    version++
    for (const listener of listeners) listener()
  }
  const loaderOf = (key: string) => (key.startsWith('slot:') ? items.get(key)?.body : kinds.get(key)?.body)
  return {
    registerKind: kind => {
      kinds.set(kind.id, kind)
      bodies.delete(kind.id)
      changed()
      return () => {
        if (kinds.get(kind.id) !== kind) return
        kinds.delete(kind.id)
        bodies.delete(kind.id)
        changed()
      }
    },
    registerSlotItem: item => {
      const key = slotItemKey(item)
      items.set(key, item)
      bodies.delete(key)
      changed()
      return () => {
        if (items.get(key) !== item) return
        items.delete(key)
        bodies.delete(key)
        changed()
      }
    },
    kinds: () => [...kinds.values()],
    kind: id => kinds.get(id),
    slotItems: slot => [...items.values()].filter(item => item.slot === slot),
    load: key => {
      const ready = bodies.get(key)
      if (ready !== undefined) return Promise.resolve(ready)
      const running = pending.get(key)
      if (running !== undefined) return running
      const loader = loaderOf(key)
      if (loader === undefined) return Promise.resolve(undefined)
      const loading = loader().then(
        body => {
          pending.delete(key)
          if (loaderOf(key) === loader) bodies.set(key, body)
          return body
        },
        (error: unknown) => {
          pending.delete(key)
          throw error
        },
      )
      pending.set(key, loading)
      return loading
    },
    loaded: key => bodies.get(key),
    version: () => version,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
