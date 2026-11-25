import { toolsSurface } from '@maocode/mcp/contracts'
import { type ModelContext, WebMcpBridge } from '@maocode/webmcp/bridge'
import { polyfillKey, webmcpPage } from '@maocode/webmcp/contracts'
import { Duration, Effect, Queue, Stream } from 'effect'
import { KernelClient } from './kernel-client.ts'
import { registry } from './layout.ts'
import type { ShellMessage, ShellMessages, ShellModel } from './main.ts'
import { shellPageActions } from './page-actions.ts'

/**
 * The shell's side of WebMCP (plugins/webmcp), a lazy chunk the shell loads only while the plugin is on and the
 * browser has `document.modelContext` (or this browser opted into the MCP-B polyfill). It asks the server whether this
 * origin may register tools, then keeps one tool per exposed operation and per page action registered, generation
 * after generation. Page actions come back as a Stream of the shell's own Messages, so they run through the same
 * update as a click.
 */

/** What `page.state` reports: what the user sees, never drafts, tokens or message bodies. */
const stateOf = (model: ShellModel) => {
  const layout = model.panels.layout
  const current = model.threads[model.currentPanel]
  return {
    connection: model.status,
    thread: { panel: model.currentPanel, threadId: current?.threadView.threadId ?? '' },
    overlays: { palette: model.palette.open, picker: model.picker.open, settings: model.settings.isOpen, sidebar: model.sidebarOpen },
    palette: { query: model.palette.query, form: model.palette.form?.operation ?? null, error: model.palette.error },
    layout: {
      focusedGroup: layout.active,
      maximized: layout.maximized,
      floating: layout.floating.map(floating => floating.group),
      groups: Object.values(layout.groups).map(group => ({
        id: group.id,
        active: group.active,
        panels: group.panels.flatMap(id => {
          const panel = layout.panels[id]
          return panel === undefined ? [] : [{ id, kind: panel.kind, title: panel.title ?? '', params: panel.params }]
        }),
      })),
    },
    kinds: registry.kinds().map(kind => ({ id: kind.id, title: kind.title, multiple: kind.multiple ?? true })),
    plugins: model.enabledPlugins,
  }
}

/**
 * The page has applied a dispatch once its Model changed and then held still for two ticks (a layout change syncs the
 * thread panels next). A dispatch that changes nothing (closing a closed palette) settles after half a second; a busy
 * page after two.
 */
const settled = (model: () => ShellModel, before: ShellModel) =>
  Effect.gen(function* () {
    let last = before
    let still = 0
    for (let tick = 0; tick < 120; tick++) {
      yield* Effect.sleep(Duration.millis(16))
      const now = model()
      const changed = now !== before
      still = changed && now === last ? still + 1 : 0
      last = now
      if ((changed && still >= 2) || (!changed && tick >= 30)) return
    }
  })

const modelContextOrPolyfill = Effect.gen(function* () {
  const native = WebMcpBridge.findModelContext()
  if (native !== undefined || globalThis.localStorage?.getItem(polyfillKey) !== 'mcp-b') return native
  yield* Effect.promise(() => import('@maocode/webmcp/polyfill').then(module => module.installPolyfill()))
  return WebMcpBridge.findModelContext()
})

export const pageAgent = (options: { readonly messages: ShellMessages; readonly model: () => ShellModel }): Stream.Stream<ShellMessage, never, KernelClient> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const modelContext: ModelContext | undefined = yield* modelContextOrPolyfill
      if (modelContext === undefined) return Stream.empty
      const access = yield* client.invoke(webmcpPage, { origin: globalThis.location.origin })
      if (!access.allowed) {
        console.info(`maocode: WebMCP tools are off for this page. ${access.reason}`)
        return Stream.empty
      }
      const dispatched = yield* Queue.unbounded<ShellMessage>()
      // A page action can open panels whose tools join the registered set (`tools.surface` with `view`).
      const viewMoved = yield* Queue.sliding<void>(1)
      const page = {
        dispatch: (messages: ReadonlyArray<ShellMessage>) =>
          Effect.suspend(() => {
            const before = options.model()
            return Queue.offerAll(dispatched, messages).pipe(Effect.andThen(settled(options.model, before)), Effect.andThen(Queue.offer(viewMoved, undefined)))
          }),
        state: () => stateOf(options.model()),
      }
      const pageTools = access.pageActions
        ? [WebMcpBridge.stateTool(page.state), ...shellPageActions(options.messages, options.model).map(action => WebMcpBridge.pageTool({ action, page }))]
        : []
      const kernel = {
        invoke: (call: { readonly operation: string; readonly input: Parameters<typeof client.invokeById>[1]; readonly correlationId: string }) =>
          client.invokeById(call.operation, call.input, { correlationId: call.correlationId }),
      }
      const tools = WebMcpBridge.makeRegistry(modelContext)
      yield* Effect.addFinalizer(() => tools.clear)
      const view = () => [...new Set(Object.values(options.model().panels.layout.panels).map(panel => panel.kind))]
      // Every generation can expose or withdraw operations: the registered set follows `tools.surface`.
      const sync = Stream.merge(client.generations, Stream.fromQueue(viewMoved)).pipe(
        Stream.mapEffect(() =>
          (access.operations
            ? client.invoke(toolsSurface, { channel: 'webmcp', surface: access.surface, view: view() }).pipe(Effect.map(listed => listed.tools))
            : Effect.succeed([])
          ).pipe(
            Effect.flatMap(listed => tools.sync([...listed.map(tool => WebMcpBridge.operationTool({ tool, kernel })), ...pageTools])),
            Effect.catch(error => Effect.sync(() => console.info(`maocode: WebMCP could not list the exposed operations: ${String(error)}`))),
          ),
        ),
        Stream.drain,
      )
      return Stream.merge(Stream.fromQueue(dispatched), sync)
    }).pipe(Effect.catch(error => Effect.sync(() => (console.info(`maocode: WebMCP is off for this page: ${String(error)}`), Stream.empty)))),
  )
