import { toolsSurface } from '@maocode/mcp/contracts'
import { WebMcpBridge } from '@maocode/webmcp/bridge'
import { type PageTool, polyfillKey, type TabDispatch, type TabResult, webmcpPage, webmcpTab } from '@maocode/webmcp/contracts'
import { Clock, Duration, Effect, Queue, Schema, Stream } from 'effect'
import { KernelClient } from './kernel-client.ts'
import { registry } from './layout.ts'
import type { ShellMessage, ShellMessages, ShellModel } from './main.ts'
import { shellPageActions } from './page-actions.ts'

/** What `page.state` reports: what the user sees, never drafts, tokens or message bodies. */
const stateOf = (model: ShellModel) => {
  const layout = model.panels.layout
  const current = model.threads[model.currentPanel]
  return {
    connection: model.status,
    thread: { panel: model.currentPanel, threadId: current?.threadView.threadId ?? '' },
    overlays: { palette: model.palette.open, picker: model.picker.open, settings: model.settings.isOpen, sidebar: model.sidebarOpen },
    layout: {
      focusedGroup: layout.active,
      maximized: layout.maximized,
      floating: layout.floating.map(floating => floating.group),
      groups: Object.values(layout.groups)
        .slice(0, 32)
        .map(group => ({
          id: group.id,
          active: group.active,
          panels: group.panels.slice(0, 32).flatMap(id => {
            const panel = layout.panels[id]
            return panel === undefined ? [] : [{ id, kind: panel.kind }]
          }),
        })),
    },
    kinds: registry
      .kinds()
      .slice(0, 128)
      .map(kind => ({ id: kind.id, title: kind.title, multiple: kind.multiple ?? true })),
    plugins: model.enabledPlugins.slice(0, 128),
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

const diagnosticContext = Effect.gen(function* () {
  if (globalThis.localStorage?.getItem(polyfillKey) !== 'mcp-b') return undefined
  const native = WebMcpBridge.findModelContext()
  if (native !== undefined) return native
  yield* Effect.promise(() => import('@maocode/webmcp/polyfill').then(module => module.installPolyfill()))
  return WebMcpBridge.findModelContext()
})

const json = Schema.is(Schema.Json)
const summarize = (tool: ReturnType<typeof WebMcpBridge.stateTool>): PageTool => {
  const summary: { -readonly [K in keyof PageTool]: PageTool[K] } = {
    name: tool.name,
    description: tool.description,
    readOnly: tool.annotations?.readOnlyHint === true,
    consequential: tool.annotations?.consequentialHint === true,
  }
  if (tool.title !== undefined) summary.title = tool.title
  if (json(tool.inputSchema)) summary.inputSchema = tool.inputSchema
  return summary
}

export const pageAgent = (options: { readonly messages: ShellMessages; readonly model: () => ShellModel }): Stream.Stream<ShellMessage, never, KernelClient> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const origin = globalThis.location.origin
      const opened = yield* client.invoke(webmcpTab, { _tag: 'Open', origin })
      if (opened._tag !== 'Opened') return Stream.make(options.messages.WebMcpPairEnded({ error: 'Could not pair this tab. Try again.' }))
      const pairing = opened.pairing
      yield* Effect.addFinalizer(() => client.invoke(webmcpTab, { _tag: 'Close', pairing }).pipe(Effect.timeout('2 seconds'), Effect.result, Effect.asVoid))
      const context = yield* diagnosticContext
      const diagnostics = context === undefined ? undefined : WebMcpBridge.makeRegistry(context)
      if (diagnostics !== undefined) yield* Effect.addFinalizer(() => diagnostics.clear)
      const dispatched = yield* Queue.unbounded<ShellMessage>()
      const current = () => options.model().webmcpPairing?.id === pairing && options.model().status === 'connected'
      const page = {
        dispatch: (messages: ReadonlyArray<ShellMessage>) =>
          Effect.suspend(() => {
            if (!current()) return Effect.void
            const before = options.model()
            return Queue.offerAll(dispatched, messages).pipe(Effect.andThen(settled(options.model, before)))
          }),
        state: () => stateOf(options.model()),
      }
      const pageTools = [
        WebMcpBridge.stateTool(page.state),
        ...shellPageActions(options.messages, options.model).map(action => WebMcpBridge.pageTool({ action, page })),
      ]
      const refusal = (message: string): TabResult => ({ _tag: 'Refused', message })
      const run = (dispatch: TabDispatch): Effect.Effect<TabResult, unknown> =>
        Effect.gen(function* () {
          if (!current()) return refusal('The browser session changed or the user revoked pairing.')
          const access = yield* client.invoke(webmcpPage, { origin })
          if (!current() || !access.allowed || (yield* Clock.currentTimeMillis) >= opened.expiresAt)
            return refusal('Pairing is no longer authorized. Pair the tab again.')
          if (dispatch._tag === 'Check') return access.operations ? { _tag: 'Checked' } : refusal('Kernel operations are off for this tab.')
          if (dispatch._tag === 'List') {
            const view = [...new Set(Object.values(options.model().panels.layout.panels).map(panel => panel.kind))]
            const listed = access.operations ? (yield* client.invoke(toolsSurface, { channel: 'webmcp', surface: access.surface, view })).tools : []
            const local = access.pageActions ? pageTools : []
            const catalog = listed.map(tool =>
              WebMcpBridge.operationTool({ tool, kernel: { invoke: () => Effect.die('Diagnostic WebMCP callbacks cannot invoke the kernel') } }),
            )
            if (diagnostics !== undefined) yield* diagnostics.sync([...local, ...catalog])
            return {
              _tag: 'Listed',
              tools: [...local, ...catalog]
                .slice(0, 512)
                .map(summarize)
                .filter(tool => JSON.stringify(tool).length < 16_384),
            }
          }
          if (!access.pageActions) return refusal('Page actions are off for this tab.')
          const tool = pageTools.find(tool => tool.name === dispatch.tool)
          if (tool === undefined) return refusal('This action is not available to automation. Use its in-page control, or list the paired tools again.')
          const answer = yield* Effect.promise(() => tool.execute(dispatch.input))
          if (!current()) return refusal('Pairing ended while the page was responding.')
          const text = answer.content.map(part => part.text).join('\n')
          if (answer.isError === true) return refusal(text.slice(0, 2048))
          if (text.length > 65_536) return refusal('The page output exceeds the WebMCP response limit.')
          if (answer.structuredContent === undefined) return { _tag: 'Called', text }
          return { _tag: 'Called', text, structuredContent: answer.structuredContent }
        })
      const poll = Effect.gen(function* () {
        const offer = yield* client.invoke(webmcpTab, { _tag: 'Poll', pairing })
        if (offer._tag !== 'Offered') return
        const claim = yield* client.invoke(webmcpTab, { _tag: 'Claim', pairing, ticket: offer.ticket })
        if (claim._tag !== 'Claimed') return
        const result = yield* run(claim.dispatch)
        yield* client.invoke(webmcpTab, { _tag: 'Finish', pairing, ticket: offer.ticket, result })
      })
      const untilExpired = poll.pipe(Effect.forever, Effect.timeout(Duration.millis(Math.max(0, opened.expiresAt - (yield* Clock.currentTimeMillis)))))
      const work = Stream.fromEffect(untilExpired).pipe(Stream.drain)
      return Stream.concat(
        Stream.make(options.messages.WebMcpPaired({ id: pairing, origin, participant: opened.participant })),
        Stream.merge(Stream.fromQueue(dispatched), work),
      )
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(Stream.make(options.messages.WebMcpPairEnded({ error: 'Could not pair this tab. Check WebMCP permissions and try again.' }))),
      ),
    ),
  ).pipe(Stream.catch(() => Stream.make(options.messages.WebMcpPairEnded({ error: 'Tab pairing ended. Pair again to reconnect.' }))))
