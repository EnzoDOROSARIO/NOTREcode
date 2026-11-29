import { Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design'
import { defineOperation } from '@maocode/kernel'
import { type IslandModule, IslandParams } from '@maocode/web-plugin'
import type { PluginModuleApiV2, PluginModuleEffectUi } from '@maocode/web-plugin/module'
import { PluginUrl } from '@maocode/web-plugin/url'
import { Effect, Layer, Option, Schema, Stream } from 'effect'
import { type UiContribution, uiModule, UiModuleUnavailable } from '../contracts.ts'
import type { Body as HostedBody } from '../registry.ts'
import type { PluginUiApi } from '../sources.ts'
import type { Invoke } from '../store.ts'
import type { Body, Registry } from './body.ts'

/**
 * How plugin UI reaches the Effect UI layout (`sources.ts` on Foldkit, `plans/work/effect-ui-phase4.md` §6): a `Builtin`
 * resolves from the page's own lazy imports, a `Module` is read with `ui.module` and imported, an `Island` comes from
 * the page's generated loader, and a `Frame` is a sandboxed iframe that reaches the kernel only through `postMessage`.
 * Every one becomes a v2 `Body` the layout draws as a child component. A `Module` that does not declare `version: 2` is
 * the v1 deprecation window: the page's v1 host, loaded only for such a module, turns its `api.hosted` body into one.
 */

/** What `api.toast` shows: one line the page keeps on screen for a few seconds (one toast at a time). */
interface PluginToastInput {
  readonly message: string
}

/** What both plugin UI API versions hand a module's factory. */
export interface PluginSharedApi {
  readonly Schema: typeof Schema
  readonly Effect: typeof Effect
  readonly Option: typeof Option
  /** Calls a kernel operation by id; the server decodes the input and checks exposure and grants as for any client. */
  readonly invoke: (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json, unknown>
  /** Says something happened, without opening a panel: the shell's one toast (`role=status`, five seconds). */
  readonly toast: (input: PluginToastInput) => void
}

/** What a `Module` body declaring `version: 2` receives: the shared API and the Effect UI namespaces it draws with. */
type PluginUiApiV2 = PluginSharedApi & PluginModuleApiV2

/**
 * The v1 compatibility host (`plans/work/effect-ui-phase4.md` §2): the v1 API a module's factory receives, and the
 * body that draws its `api.hosted` answer. Only this host holds Foldkit, so the page imports it lazily.
 */
interface PluginV1Host {
  readonly api: (shared: PluginSharedApi) => PluginUiApi
  readonly host: (body: HostedBody<never>) => Body<IslandParams>
}

/**
 * The page's half of the plugin UI API: Effect UI's namespaces for a v2 module, and the v1 host for a module that
 * still answers `api.hosted`. Both load on first use.
 */
export interface PluginEffectUi {
  readonly load: () => Promise<PluginModuleEffectUi>
  readonly v1: () => Promise<PluginV1Host>
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type PanelKindOf<R> = Parameters<Registry<R>['registerKind']>[0]
type SlotItemOf<R> = Parameters<Registry<R>['registerSlotItem']>[0]

/** A call by operation id with encoded JSON: what plugin code holding no contract module uses. */
type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

const decodeJson = Schema.decodeUnknownEffect(Schema.Json)

/**
 * A kernel call by operation id. Over a transport pass its `invokeById` (the server decodes and checks the call); an
 * in-process kernel can take a Json-typed stand-in contract, which a remote server would refuse as drifted.
 */
const invokeById = (invoke: Invoke, byId?: InvokeById) => (operation: string, input: Schema.Json) =>
  byId === undefined
    ? invoke(defineOperation({ id: operation, kind: 'query', input: Schema.Json, output: Schema.Json }), input)
    : Effect.flatMap(byId(operation, input), decodeJson)

const sharedApi = (options: {
  readonly invoke: Invoke
  readonly invokeById?: InvokeById
  readonly toast?: (input: PluginToastInput) => void
}): PluginSharedApi => ({
  Schema,
  Effect,
  Option,
  invoke: invokeById(options.invoke, options.invokeById),
  toast: options.toast ?? (() => undefined),
})

const isHostedBody = (value: unknown): value is HostedBody<never> =>
  typeof value === 'object' &&
  value !== null &&
  'init' in value &&
  'update' in value &&
  'view' in value &&
  typeof value.init === 'function' &&
  typeof value.update === 'function' &&
  typeof value.view === 'function'

/**
 * What a v2 module answers with: an Effect UI component and the events it emits. A module imported from a `data:` URL
 * holds no service tag of its own, so the only one it can ask for is the page's `IslandParams` (`api.params`).
 */
const isIslandModule = (value: unknown): value is IslandModule<unknown, IslandParams> =>
  typeof value === 'object' &&
  value !== null &&
  'component' in value &&
  'events' in value &&
  typeof value.component === 'function' &&
  Schema.isSchema(value.events)

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

const pageSearch = () => (typeof globalThis.location === 'undefined' ? '' : globalThis.location.search)

/**
 * An island as a v2 body. The URL parameters it declares (`IslandModule.urlParams`) are read once, as it loads, and
 * reach it through `IslandParams` under its panel params, which win.
 */
const islandBody = <R>(options: { readonly id: string; readonly island: IslandModule<unknown, R>; readonly search: () => string }): Body<R | IslandParams> => {
  const declared = options.island.urlParams
  if (declared === undefined) return { component: options.island.component, events: options.island.events }
  const carried = PluginUrl.read({ plugin: options.id, params: declared, search: options.search() })
  const withUrl = Layer.effect(
    IslandParams,
    Effect.gen(function* () {
      const params = yield* IslandParams
      return IslandParams.of({ ...carried, ...params })
    }),
  )
  return { component: options.island.component.pipe(Component.provide([withUrl])), events: options.island.events }
}

/**
 * Imports a plugin module from its source text and builds its body: a v2 module's `{ component, events }` is the body,
 * a v1 module's `api.hosted` body is drawn by the page's v1 host.
 */
const importModuleBody = async (
  options: { readonly source: string; readonly name: string } & (
    | { readonly version: 2; readonly api: PluginUiApiV2 }
    | { readonly version: 1; readonly api: PluginUiApi; readonly host: PluginV1Host['host'] }
  ),
): Promise<Body<IslandParams>> => {
  const module: unknown = await import(/* @vite-ignore */ `data:text/javascript;base64,${toBase64(options.source)}`)
  if (typeof module !== 'object' || module === null || !('default' in module) || typeof module.default !== 'function')
    throw new UiModuleUnavailable({
      message: `${options.name} has no default export`,
      hint: 'Export a default function that takes the plugin UI API and returns api.hosted({...}), then rebuild the plugin.',
    })
  const answer: unknown = module.default(options.api)
  if (options.version === 2) {
    if (isIslandModule(answer)) return answer
    throw new UiModuleUnavailable({
      message: `${options.name}'s default export did not return an Effect UI island`,
      hint: 'Return { component, events } — an Effect UI component and its events schema — from the default export, then rebuild the plugin.',
    })
  }
  if (isHostedBody(answer)) return options.host(answer)
  if (isIslandModule(answer))
    throw new UiModuleUnavailable({
      message: `${options.name} answers with an Effect UI island, and this page hosts none`,
      hint: 'Update the web app, or return api.hosted({...}) when api.version is not 2, then rebuild the plugin.',
    })
  throw new UiModuleUnavailable({
    message: `${options.name}'s default export did not return a hosted body`,
    hint: 'Return api.hosted({ State, Message, Input, init, update, render }) from the default export, then rebuild the plugin.',
  })
}

/** Whether a frame may call `operation`: an exact id or a `prefix.*` grant. */
const granted = (allowed: ReadonlyArray<string>, operation: string) =>
  allowed.some(grant => grant === operation || (grant.endsWith('.*') && operation.startsWith(grant.slice(0, -1))))

/**
 * What each plugin's sandboxed frame may call: the operations it serves plus the cross-plugin ones it declared
 * (`plugins.list` → `exposes` and `calls`). A plugin that only serves its own operations grants nothing extra.
 */
const grantTable = (plugins: ReadonlyArray<{ readonly id: string; readonly exposes: ReadonlyArray<string>; readonly calls: ReadonlyArray<string> }>) =>
  Object.fromEntries(plugins.map(plugin => [plugin.id, [...new Set([...plugin.exposes, ...plugin.calls])]]))

const FrameRequest = Schema.Struct({ type: Schema.Literal('mao.invoke'), id: Schema.String, operation: Schema.String, input: Schema.Json })
const decodeRequest = Schema.decodeUnknownOption(FrameRequest)
const isReady = Schema.is(Schema.Struct({ type: Schema.Literal('mao.ready') }))

let tokenNames: ReadonlyArray<string> | undefined

/** Every `--mao-*` custom property the page's stylesheets declare (the plugin styling contract), read once. */
const declaredTokens = (): ReadonlyArray<string> => {
  if (tokenNames !== undefined) return tokenNames
  const names = new Set<string>()
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) for (const name of Array.from(rule.style)) if (name.startsWith('--mao-')) names.add(name)
      if (rule instanceof CSSGroupingRule) walk(rule.cssRules)
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules)
    } catch {
      // A cross-origin sheet cannot be read; the page's own tokens are in its own sheet.
    }
  }
  tokenNames = [...names].sort()
  return tokenNames
}

/**
 * The page's design tokens as they resolve now, for a sandboxed frame that cannot read the page's stylesheet:
 * `{ scheme, name, tokens: { '--mao-color-fg': '#171717', … } }`. The scheme and theme are the page's own when it
 * picked them (`data-scheme`, `data-theme` on `<html>`), else the system's. Sent with `mao.init` and again as
 * `mao.theme` whenever either changes.
 */
const pageTheme = () => {
  const root = document.documentElement
  const style = getComputedStyle(root)
  const tokens = Object.fromEntries(declaredTokens().map(name => [name, style.getPropertyValue(name).trim()]))
  const scheme = root.dataset['scheme'] ?? (globalThis.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  return { scheme, name: root.dataset['theme'] ?? 'default', tokens }
}

const describe = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error)

/** The frame route's URL for one plugin file (`ui/tasks.html` -> `/ui/frame/task-collab/tasks.html`), segment-encoded. */
const frameSrc = (plugin: string, path: string): string =>
  `/ui/frame/${encodeURIComponent(plugin)}/${path
    .replace(/^ui\//u, '')
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')}`

/** The frame fills its slot like any view; its page draws its own content. */
const frameClass = css.class({ display: 'block', width: '100%', minHeight: '420px', border: '0', colorScheme: 'normal' })

type PageTheme = ReturnType<typeof pageTheme>

/** What the page posts to a frame: its input and the theme, a theme change, or the answer to one of its calls. */
type FrameReply =
  | { readonly type: 'mao.init'; readonly input: Readonly<Record<string, string>>; readonly theme: PageTheme }
  | { readonly type: 'mao.theme'; readonly theme: PageTheme }
  | { readonly type: 'mao.result'; readonly id: string; readonly ok: true; readonly output: Schema.Json }
  | { readonly type: 'mao.result'; readonly id: string; readonly ok: false; readonly error: { readonly message: string; readonly hint?: string } }

const FrameMessage = UiSchema.TaggedEnum({ Bridged: {} })
const FrameEvents = UiSchema.TaggedEnum({})

/**
 * A sandboxed iframe as a v2 body. The frame gets `{ type: 'mao.init', input, theme }` once loaded (its input is the
 * panel's params or the slot's input) and answers its own `mao.invoke` requests with `mao.result`; a call outside its
 * grants is refused in the page, before any network.
 */
const frameBody = (options: {
  readonly src: string
  readonly title: string
  readonly allowed: ReadonlyArray<string>
  readonly invoke: Invoke
  readonly invokeById?: InvokeById | undefined
}): Body<IslandParams> => {
  const call = invokeById(options.invoke, options.invokeById)
  const Bridge = Mount.makeStream('LayoutFrameBridge', { args: {} }, (frame: HTMLIFrameElement) =>
    Stream.callback<never, never, IslandParams>(() =>
      Effect.gen(function* () {
        const input = yield* IslandParams
        const reply = (data: FrameReply) => frame.contentWindow?.postMessage(data, '*')
        const onMessage = (event: MessageEvent) => {
          if (event.source !== frame.contentWindow) return
          // A frame that loaded before this listener asks for its input instead of waiting for a load event.
          if (isReady(event.data)) return reply({ type: 'mao.init', input, theme: pageTheme() })
          const request = decodeRequest(event.data)
          if (Option.isNone(request)) return
          const { id, operation } = request.value
          if (!granted(options.allowed, operation)) {
            reply({
              type: 'mao.result',
              id,
              ok: false,
              error: {
                message: `${operation} is not granted to this view`,
                hint: 'Grant the operation to the plugin in its settings, or ask the plugin author to request it.',
              },
            })
            return
          }
          Effect.runFork(
            call(operation, request.value.input).pipe(
              Effect.match({
                onSuccess: output => reply({ type: 'mao.result', id, ok: true, output }),
                onFailure: error => reply({ type: 'mao.result', id, ok: false, error: { message: describe(error) } }),
              }),
            ),
          )
        }
        const onLoad = () => reply({ type: 'mao.init', input, theme: pageTheme() })
        const scheme = globalThis.matchMedia('(prefers-color-scheme: dark)')
        const onScheme = () => reply({ type: 'mao.theme', theme: pageTheme() })
        // The shell repaints by setting `data-scheme` / `data-theme`: the frame follows once the page has.
        const painted = new MutationObserver(onScheme)
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            window.addEventListener('message', onMessage)
            frame.addEventListener('load', onLoad)
            scheme.addEventListener('change', onScheme)
            painted.observe(document.documentElement, { attributes: true, attributeFilter: ['data-scheme', 'data-theme'] })
          }),
          () =>
            Effect.sync(() => {
              window.removeEventListener('message', onMessage)
              frame.removeEventListener('load', onLoad)
              scheme.removeEventListener('change', onScheme)
              painted.disconnect()
            }),
        )
        // A frame can finish loading before the mount runs: send the input now too (a frame still loading drops it).
        onLoad()
        return yield* Effect.never
      }),
    ),
  )
  const component = Html.component({ name: 'LayoutFrame', model: Schema.Struct({}), message: FrameMessage, events: FrameEvents }).make({
    init: () => ({}),
    update: { Bridged: $ => $ },
    view: h =>
      h.iframe
        .attr('sandbox', 'allow-scripts')
        .attr('src', options.src)
        .attr('title', options.title)
        .attr('data-wb-frame', options.title)
        .class(frameClass)
        .onMount(Bridge({})),
  })
  return { component, events: FrameEvents }
}

/**
 * Registers what `ui.contributions` listed: each entry's body loads on first show, from the page's builtins, a plugin
 * module, an island or a sandboxed frame. Returns a function that unregisters them all (a plugin was disabled).
 */
const registerContributions = <R>(options: {
  readonly registry: Registry<R | IslandParams>
  readonly entries: ReadonlyArray<UiContribution>
  readonly builtins: Readonly<Record<string, () => Promise<Body<R | IslandParams>>>>
  /** The plugin components the page bundles (its generated loader), by module specifier. */
  readonly island?: (entry: { readonly id: string; readonly module: string; readonly panel: boolean }) => Promise<IslandModule<unknown, R | IslandParams>>
  /** Effect UI's namespaces and the v1 host; absent on a page without them. */
  readonly effectUi?: PluginEffectUi
  readonly invoke: Invoke
  /** Calls by id over the transport, for plugin modules and frames (see `invokeById`). */
  readonly invokeById?: InvokeById
  /** The mask class drawing an entry's `icon` (the shell's `iconMasks`); omitted draws none. */
  readonly icons?: (name: string) => string | undefined
  /** Operation grants per plugin, for frames (`grantTable` over `plugins.list`). Default: none. */
  readonly grants?: Readonly<Record<string, ReadonlyArray<string>>>
  /** Where `api.toast` goes (the page's one toast); a page without a toast sink drops it. */
  readonly toast?: (input: PluginToastInput) => void
  /** The page's address bar query, for the URL parameters an island declares. Default `location.search`. */
  readonly search?: () => string
}): (() => void) => {
  const shared = sharedApi(options)
  const search = options.search ?? pageSearch
  const read = (plugin: string, path: string) =>
    // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- the registry's loaders are Promises: the kernel call leaves Effect here.
    Effect.runPromise(options.invoke(uiModule, { plugin, path }).pipe(Effect.map(file => file.source)))
  const loader = (entry: UiContribution) => (): Promise<Body<R | IslandParams>> => {
    const source = entry.source
    switch (source._tag) {
      case 'Builtin': {
        const builtin = options.builtins[source.id]
        return builtin === undefined ? Promise.reject(new Error(`the page has no built-in view ${source.id}; update the web app`)) : builtin()
      }
      case 'Island': {
        const island = options.island?.({ id: entry.id, module: source.module, panel: entry._tag === 'PanelKind' })
        return island === undefined
          ? Promise.reject(new Error(`this page cannot host island ${source.module}; update the web app`))
          : island.then(module => islandBody({ id: entry.id, island: module, search }))
      }
      case 'Module': {
        const name = `${entry.plugin}/${source.path}`
        const effectUi = options.effectUi
        if (source.version !== 2) {
          if (effectUi === undefined)
            return Promise.reject(new Error(`this page cannot host the v1 module ${name}: update the web app, or move the module to version 2`))
          return Promise.all([read(entry.plugin, source.path), effectUi.v1()]).then(([text, v1]) =>
            importModuleBody({ source: text, name, version: 1, api: v1.api(shared), host: v1.host }),
          )
        }
        // A module that wants the v2 API cannot run on a page without Effect UI, and reading the file first would only
        // report it as a broken body: refuse here, naming the entry and the upgrade.
        if (effectUi === undefined)
          return Promise.reject(new Error(`this page cannot host the version 2 module ${name}: update the web app, or ship the module's v1 api.hosted body`))
        return Promise.all([read(entry.plugin, source.path), effectUi.load()]).then(([text, namespaces]) =>
          importModuleBody({ source: text, name, version: 2, api: { ...shared, version: 2, ...namespaces } }).then(island =>
            islandBody({ id: entry.id, island, search }),
          ),
        )
      }
      case 'Frame':
        // The document is served from its own route (`/ui/frame/<plugin>/<file>`) with a frame policy: a `srcdoc` frame
        // inherits the page's CSP, which refuses the script every frame needs. Reading it here keeps a missing file an
        // error the panel reports, rather than a blank 404 document.
        return read(entry.plugin, source.path).then(() =>
          frameBody({
            src: frameSrc(entry.plugin, source.path),
            title: entry.title ?? entry.id,
            allowed: options.grants?.[entry.plugin] ?? [],
            invoke: options.invoke,
            invokeById: options.invokeById,
          }),
        )
    }
  }
  /** A kind or item as it is assembled: an optional field is set only when the entry has it. */
  type KindDraft = Mutable<PanelKindOf<R | IslandParams>>
  type ItemDraft = Mutable<SlotItemOf<R | IslandParams>>
  const iconOf = (name: string | undefined) => (name === undefined ? undefined : options.icons?.(name))
  const kindOf = (entry: Extract<UiContribution, { readonly _tag: 'PanelKind' }>) => {
    const kind: KindDraft = { id: entry.id, title: entry.title, plugin: entry.plugin, body: loader(entry) }
    const icon = iconOf(entry.icon)
    if (icon !== undefined) kind.icon = icon
    if (entry.multiple !== undefined) kind.multiple = entry.multiple
    return kind
  }
  const itemOf = (entry: Extract<UiContribution, { readonly _tag: 'SlotItem' }>) => {
    const item: ItemDraft = { slot: entry.slot, id: entry.id, plugin: entry.plugin, body: loader(entry) }
    const icon = iconOf(entry.icon)
    if (entry.title !== undefined) item.title = entry.title
    if (icon !== undefined) item.icon = icon
    if (entry.before !== undefined) item.before = entry.before
    if (entry.after !== undefined) item.after = entry.after
    if (entry.rank !== undefined) item.rank = entry.rank
    return item
  }
  const disposers = options.entries.map(entry =>
    entry._tag === 'PanelKind' ? options.registry.registerKind(kindOf(entry)) : options.registry.registerSlotItem(itemOf(entry)),
  )
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/** Plugin UI sources on the Effect UI registry: module, island and frame bodies, grants, registration from `ui.contributions`. */
export const PluginUi = { importModuleBody, sharedApi, granted, grantTable, frameBody, registerContributions }
