import { defineOperation } from '@maocode/kernel'
import type { IslandModule } from '@maocode/web-plugin'
import type { PluginModuleApiV2, PluginModuleEffectUi } from '@maocode/web-plugin/module'
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { Command, Mount } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import { type UiContribution, uiModule, UiModuleUnavailable } from './contracts.ts'
import { hosted, type HostedBody } from './hosted.ts'
import { type Body, Params, type Registry } from './registry.ts'
import type { Invoke } from './store.ts'

/**
 * How plugin UI reaches the page (plans/09-decisions.md "Plugin UI delivery"). A first-party view is a `Builtin`,
 * resolved by id from the shell's own lazy imports. A trusted plugin ships a prebuilt ES module in its `ui/` folder:
 * the page reads it with `ui.module` (the same kernel channel as every call, so it works over the relay too) and
 * imports it; the module's default export receives this API object instead of bundling its own Effect and Foldkit.
 * An isolated plugin ships an HTML page that runs in a sandboxed iframe (opaque origin, scripts only) and reaches
 * the kernel only through `postMessage`, for the operations it was granted.
 */

/** What `api.toast` shows: one line the page keeps on screen for a few seconds (one toast at a time). */
export interface PluginToastInput {
  readonly message: string
}

export interface PluginUiApi {
  readonly Schema: typeof Schema
  readonly Effect: typeof Effect
  readonly Option: typeof Option
  readonly defineView: typeof defineView
  readonly defineMessageUnion: typeof defineMessageUnion
  /** Foldkit's Commands (`Command.define`): what `update` and `init` return to call `invoke` and get a Message back. */
  readonly Command: typeof Command
  /** Foldkit's Mounts (`Mount.define`, `h.OnMount`): work that starts each time an element is on the page. */
  readonly Mount: typeof Mount
  readonly hosted: <State, Message, Input>(body: HostedBody<State, Message, Input>) => Body<never>
  /** Calls a kernel operation by id; the server decodes the input and checks exposure and grants as for any client. */
  readonly invoke: (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json, unknown>
  /** Says something happened, without opening a panel: the shell's one toast (`role=status`, five seconds). */
  readonly toast: (input: PluginToastInput) => void
}

/** A call by operation id with encoded JSON: what plugin code holding no contract module uses. */
export type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

/**
 * What a `Module` body receives when its entry declares `version: 2`: the v1 API, the version it may rely on, and the
 * Effect UI namespaces it draws with, all supplied by the page (`plans/work/effect-ui-module-v2.md`). A module built
 * for both hosts asks `api.version === 2` and answers `api.hosted({...})` where it is absent.
 */
export interface PluginUiApiV2 extends PluginUiApi, PluginModuleApiV2 {}

/**
 * The page's half of the v2 API: it holds Effect UI, so `docklayout` never loads it (the page's entry budget) and only
 * asks. `load` fetches the namespaces from a chunk of their own; `host` mounts the island a module answers with, under
 * the entry's id, and hands the layout the body it keeps.
 */
export interface PluginEffectUi {
  readonly load: () => Promise<PluginModuleEffectUi>
  readonly host: (options: { readonly id: string; readonly panel: boolean; readonly island: IslandModule }) => Promise<Body<never>>
}

const decodeJson = Schema.decodeUnknownEffect(Schema.Json)

/**
 * A kernel call by operation id. Over a transport pass its `invokeById` (the server decodes and checks the call); an
 * in-process kernel can take a Json-typed stand-in contract, which a remote server would refuse as drifted.
 */
const invokeById = (invoke: Invoke, byId?: InvokeById) => (operation: string, input: Schema.Json) =>
  byId === undefined
    ? invoke(defineOperation({ id: operation, kind: 'query', input: Schema.Json, output: Schema.Json }), input)
    : Effect.flatMap(byId(operation, input), decodeJson)

const pluginUiApi = (invoke: Invoke, byId?: InvokeById, toast: (input: PluginToastInput) => void = () => undefined): PluginUiApi => ({
  Schema,
  Effect,
  Option,
  defineView,
  defineMessageUnion,
  Command,
  Mount,
  hosted: body => hosted(body),
  invoke: invokeById(invoke, byId),
  toast,
})

const isBody = (value: unknown): value is Body<never> =>
  typeof value === 'object' &&
  value !== null &&
  'init' in value &&
  'update' in value &&
  'view' in value &&
  typeof value.init === 'function' &&
  typeof value.update === 'function' &&
  typeof value.view === 'function'

/** What a v2 module answers with: the island the page mounts and the events it emits. */
const isIslandModule = (value: unknown): value is IslandModule =>
  typeof value === 'object' &&
  value !== null &&
  'component' in value &&
  'events' in value &&
  typeof value.component === 'function' &&
  Schema.isSchema(value.events)

const hasFactory = (value: unknown): value is { readonly default: (api: PluginUiApi) => unknown } =>
  typeof value === 'object' && value !== null && 'default' in value && typeof value.default === 'function'

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * Imports a plugin module from its source text and builds its body with the plugin API: a Foldkit `hosted` body on the
 * v1 API, or the island a v2 module answers with, hosted by the page (`hostIsland`).
 */
const importModuleBody = async (options: {
  readonly source: string
  readonly api: PluginUiApi & { readonly version?: 2 | undefined }
  readonly name: string
  /** Hosts a v2 module's island; the loader only calls it for a module whose entry asked for `version: 2`. */
  readonly hostIsland?: (island: IslandModule) => Promise<Body<never>>
}): Promise<Body<never>> => {
  const module: unknown = await import(/* @vite-ignore */ `data:text/javascript;base64,${toBase64(options.source)}`)
  if (!hasFactory(module))
    throw new UiModuleUnavailable({
      message: `${options.name} has no default export`,
      hint: 'Export a default function that takes the plugin UI API and returns api.hosted({...}), then rebuild the plugin.',
    })
  const answer: unknown = module.default(options.api)
  if (isBody(answer)) return answer
  if (isIslandModule(answer)) {
    if (options.hostIsland === undefined)
      throw new UiModuleUnavailable({
        message: `${options.name} answers with an Effect UI island, and this page hosts none`,
        hint: 'Update the web app, or return api.hosted({...}) when api.version is not 2, then rebuild the plugin.',
      })
    return options.hostIsland(answer)
  }
  throw new UiModuleUnavailable({
    message:
      options.api.version === 2
        ? `${options.name}'s default export did not return an Effect UI island`
        : `${options.name}'s default export did not return a hosted body`,
    hint:
      options.api.version === 2
        ? 'Return { component, events } — an Effect UI component and its events schema — from the default export, then rebuild the plugin.'
        : 'Return api.hosted({ State, Message, Input, init, update, render }) from the default export, then rebuild the plugin.',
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

/**
 * A sandboxed iframe as a hosted body. The frame gets `{ type: 'mao.init', input, theme }` once loaded and answers its own
 * `mao.invoke` requests with `mao.result`; a call outside its grants is refused in the page, before any network.
 */
const frameBody = (options: {
  readonly src: string
  readonly title: string
  readonly allowed: ReadonlyArray<string>
  readonly invoke: Invoke
  readonly invokeById?: InvokeById
}): Body<never> => {
  const call = invokeById(options.invoke, options.invokeById)
  const State = Schema.Struct({})
  const Message = defineMessageUnion({ Bridged: {} })
  const Bridge = Mount.defineStream('LayoutFrameBridge', {
    args: { input: Params },
    messages: [Message.Bridged],
    execute: ({ element, input }) =>
      Stream.callback<typeof Message.Bridged.Type>(queue =>
        Effect.gen(function* () {
          const frame = element instanceof HTMLIFrameElement ? element : undefined
          const reply = (data: unknown) => frame?.contentWindow?.postMessage(data, '*')
          const onMessage = (event: MessageEvent) => {
            if (frame === undefined || event.source !== frame.contentWindow) return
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
              frame?.addEventListener('load', onLoad)
              scheme.addEventListener('change', onScheme)
              painted.observe(document.documentElement, { attributes: true, attributeFilter: ['data-scheme', 'data-theme'] })
            }),
            () =>
              Effect.sync(() => {
                window.removeEventListener('message', onMessage)
                frame?.removeEventListener('load', onLoad)
                scheme.removeEventListener('change', onScheme)
                painted.disconnect()
              }),
          )
          // `srcdoc` can finish loading before the mount runs: send the input now too (a frame still loading drops it).
          onLoad()
          Queue.offerUnsafe(queue, Message.Bridged())
          return yield* Effect.never
        }),
      ),
  })
  const view = defineView<typeof State.Type, typeof Message.Type, Params>((_state, input, h) =>
    h.iframe(
      [
        h.Sandbox('allow-scripts'),
        h.Src(options.src),
        h.Title(options.title),
        h.DataAttribute('wb-frame', options.title),
        // The frame fills its slot like any view; its page draws its own content.
        h.Style({ display: 'block', width: '100%', minHeight: '420px', border: '0', colorScheme: 'normal' }),
        h.OnMount(Bridge({ input })),
      ],
      [],
    ),
  )
  return hosted({
    State,
    Message,
    Input: Params,
    init: () => ({}),
    update: state => ({ model: state }),
    render: render => render.h.submodel({ slotId: render.slotId, view, model: render.state, viewInputs: render.input, toParentMessage: render.wrap }),
  })
}

/**
 * Registers what `ui.contributions` listed: each entry's body loads on first show, from the shell's builtins, a
 * plugin module, an island or a sandboxed frame. Returns a function that unregisters them all (a plugin was disabled).
 */
const registerContributions = <R>(options: {
  readonly registry: Registry<R>
  readonly entries: ReadonlyArray<UiContribution>
  readonly builtins: Readonly<Record<string, () => Promise<Body<never>>>>
  readonly island?: (entry: { readonly id: string; readonly module: string; readonly panel: boolean }) => Promise<Body<never>>
  /** Effect UI's namespaces and hosting, for a module whose entry declares `version: 2`; absent on a page without it. */
  readonly effectUi?: PluginEffectUi
  readonly invoke: Invoke
  /** Calls by id over the transport, for plugin modules and frames (see `invokeById`). */
  readonly invokeById?: InvokeById
  /** The shell's icon by name, for an entry's `icon`; omitted draws none. */
  readonly icons?: (name: string) => (<Message>(h: HtmlBuilder<Message>) => Html) | undefined
  /** Operation grants per plugin, for frames (`plugins.info` capabilities). Default: none. */
  readonly grants?: Readonly<Record<string, ReadonlyArray<string>>>
  /** Where `api.toast` goes (the page's one toast); a page without a toast sink drops it. */
  readonly toast?: (input: PluginToastInput) => void
}): (() => void) => {
  const api = pluginUiApi(options.invoke, options.invokeById, options.toast)
  const read = (plugin: string, path: string) => Effect.runPromise(options.invoke(uiModule, { plugin, path }).pipe(Effect.map(file => file.source)))
  const loader = (entry: UiContribution) => (): Promise<Body<never>> => {
    const source = entry.source
    switch (source._tag) {
      case 'Builtin': {
        const builtin = options.builtins[source.id]
        return builtin === undefined ? Promise.reject(new Error(`the page has no built-in view ${source.id}; update the web app`)) : builtin()
      }
      case 'Island':
        return (
          options.island?.({ id: entry.id, module: source.module, panel: entry._tag === 'PanelKind' }) ??
          Promise.reject(new Error(`this page cannot host island ${source.module}; update the web app`))
        )
      case 'Module': {
        const name = `${entry.plugin}/${source.path}`
        if (source.version !== 2) return read(entry.plugin, source.path).then(text => importModuleBody({ source: text, api, name }))
        // A module that wants the v2 API cannot run on a page without Effect UI, and reading the file first would only
        // report it as a broken body: refuse here, naming the entry and the upgrade.
        const effectUi = options.effectUi
        if (effectUi === undefined)
          return Promise.reject(new Error(`this page cannot host the version 2 module ${name}: update the web app, or ship the module's v1 api.hosted body`))
        return Promise.all([read(entry.plugin, source.path), effectUi.load()]).then(([text, namespaces]) => {
          const apiV2: PluginUiApiV2 = { ...api, version: 2, ...namespaces }
          return importModuleBody({
            source: text,
            api: apiV2,
            name,
            hostIsland: island => effectUi.host({ id: entry.id, panel: entry._tag === 'PanelKind', island }),
          })
        })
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
            ...(options.invokeById === undefined ? {} : { invokeById: options.invokeById }),
          }),
        )
    }
  }
  const iconFor = (name: string | undefined) => {
    const icon = name === undefined ? undefined : options.icons?.(name)
    return icon === undefined ? {} : { icon }
  }
  const disposers = options.entries.map(entry =>
    entry._tag === 'PanelKind'
      ? options.registry.registerKind({
          id: entry.id,
          title: entry.title,
          plugin: entry.plugin,
          body: loader(entry),
          ...iconFor(entry.icon),
          ...(entry.multiple === undefined ? {} : { multiple: entry.multiple }),
        })
      : options.registry.registerSlotItem({
          slot: entry.slot,
          id: entry.id,
          plugin: entry.plugin,
          body: loader(entry),
          ...(entry.title === undefined ? {} : { title: entry.title }),
          ...iconFor(entry.icon),
          ...(entry.before === undefined ? {} : { before: entry.before }),
          ...(entry.after === undefined ? {} : { after: entry.after }),
          ...(entry.rank === undefined ? {} : { rank: entry.rank }),
        }),
  )
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/** Plugin UI sources: the API object modules receive, module and frame bodies, grants, registration from `ui.contributions`. */
export const PluginUi = { importModuleBody, invokeById, pluginUiApi, granted, grantTable, frameBody, registerContributions }
