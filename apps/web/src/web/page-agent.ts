import { toolsSurface } from '@notrecode/mcp/contracts'
import { type PageCall, WebMcpBridge } from '@notrecode/webmcp/bridge'
import { PagePick } from '@notrecode/webmcp/pick'
import { PageReads } from '@notrecode/webmcp/reads'
import { type PageTool, polyfillKey, type TabDispatch, type TabResult, webmcpPage, webmcpTab } from '@notrecode/webmcp/contracts'
import { Deferred, Duration, Effect, Queue, Schema, Stream } from 'effect'
import { KernelClient } from './kernel-client.ts'
import type { ShellRegistry } from './shell/shell-layout.ts'
import { modelPickerItem } from './shell/model-picker-item.ts'
import type { ShellMessage, ShellMessages, ShellModel } from './shell/shell-model.ts'
import { shellPageActions } from './page-actions.ts'
import { pageActions } from './shell-actions.ts'
import { WebCommands } from './ui-control/commands.ts'
import { makeWebUiController } from './ui-control/controller.ts'

/** What `page.state` reports: what the user sees, never drafts, tokens or message bodies. */
const stateOf = (model: ShellModel, renderRevision: number, registry: ShellRegistry) => {
  const layout = model.panels.layout
  const current = model.threads[model.currentPanel]
  return {
    /**
     * Monotonic renders seen: every Model change moves it, so a caller can wait for the next one instead of sleeping.
     * It is not the frame's `revision`, which counts the commands the controller applied.
     */
    renderRevision,
    connection: model.status,
    thread: { panel: model.currentPanel, threadId: current?.threadView.threadId ?? '' },
    overlays: { palette: model.palette.open, picker: model.composerPopover === modelPickerItem, settings: model.settings.isOpen, sidebar: model.sidebarOpen },
    layout: {
      focusedGroup: layout.active,
      // Which menu is open (`menu:<group>`, `tabs:<group>`, `tabs:phone`) and whether the phone layout is the one showing.
      menu: model.panels.menu,
      phone: model.panels.phone,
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
      // `params` names what `page.layout.open` fills from the focused thread; `instanceKey` the param one tab is per
      // (`threadId` for a thread tab), so an agent knows which kinds show one thread.
      .map(kind => ({ id: kind.id, title: kind.title, multiple: kind.multiple ?? true, params: kind.params ?? [], instanceKey: kind.instanceKey ?? null })),
    plugins: model.enabledPlugins.slice(0, 128),
  }
}

/**
 * One render frame: the browser's paint clock is the event completion waits on, never a guessed sleep. A runtime
 * without animation frames (a test) falls back on Effect's clock, which the TestClock can drive.
 */
const nextFrame = (): Effect.Effect<void> =>
  'requestAnimationFrame' in globalThis
    ? Effect.promise(() => new Promise<void>(resolve => globalThis.requestAnimationFrame(() => resolve())))
    : Effect.sleep(Duration.millis(16))

/**
 * The page has applied a dispatch once its Model changed and the browser painted the new tree. A dispatch that changes
 * nothing (closing a closed palette) settles after thirty frames, half a second.
 */
const applied = (options: { readonly model: () => ShellModel; readonly before: ShellModel }) =>
  Effect.gen(function* () {
    let changed = false
    for (let frame = 0; frame < 30 && !changed; frame++) {
      yield* nextFrame()
      changed = options.model() !== options.before
    }
    if (changed) {
      yield* nextFrame()
      yield* nextFrame()
    }
  })

const diagnosticContext = Effect.gen(function* () {
  if (globalThis.localStorage?.getItem(polyfillKey) !== 'mcp-b') return undefined
  const native = WebMcpBridge.findModelContext()
  if (native !== undefined) return native
  yield* Effect.promise(() => import('@notrecode/webmcp/polyfill').then(module => module.installPolyfill()))

  return WebMcpBridge.findModelContext()
})

/** `PageTool` with its optional fields writable, so the summary is filled in a step at a time. */
type MutablePageTool = { -readonly [K in keyof PageTool]: PageTool[K] }

const json = Schema.is(Schema.Json)
const summarize = (tool: ReturnType<typeof WebMcpBridge.stateTool>): PageTool => {
  const summary: MutablePageTool = {
    name: tool.name,
    description: tool.description,
    readOnly: tool.annotations?.readOnlyHint === true,
    consequential: tool.annotations?.consequentialHint === true,
  }
  if (tool.title !== undefined) summary.title = tool.title
  if (json(tool.inputSchema)) summary.inputSchema = tool.inputSchema
  return summary
}

export const pageAgent = (options: {
  readonly messages: ShellMessages
  readonly model: () => ShellModel
  /** The page's registry, whose kinds `page.state` lists. */
  readonly registry: ShellRegistry
}): Stream.Stream<ShellMessage, never, KernelClient> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const origin = globalThis.location.origin
      const opened = yield* client.invoke(webmcpTab, { _tag: 'Open', origin, auto: options.model().webmcpAuto === 'pairing' })
      if (opened._tag !== 'Opened') return Stream.make(options.messages.WebMcpPairEnded({ error: 'Could not pair this tab. Try again.' }))
      const pairing = opened.pairing
      yield* Effect.addFinalizer(() => client.invoke(webmcpTab, { _tag: 'Close', pairing }).pipe(Effect.timeout('2 seconds'), Effect.result, Effect.asVoid))
      const context = yield* diagnosticContext
      const diagnostics = context === undefined ? undefined : WebMcpBridge.makeRegistry(context)
      if (diagnostics !== undefined) yield* Effect.addFinalizer(() => diagnostics.clear)
      const dispatched = yield* Queue.unbounded<ShellMessage>()
      const current = () => options.model().webmcpPairing?.id === pairing && options.model().status === 'connected'
      let renderRevision = 0
      /** What `page.wait` calls wait on: each gate opens on the first render past its own `after`. */
      const pending = new Set<{ readonly after: number; readonly gate: Deferred.Deferred<void> }>()
      /**
       * The render revision: every Model change — a page action, a server push, a kernel answer — counts once. The
       * watcher below calls this on each frame, and a dispatch calls it before answering, so an answer's render
       * revision already includes the update it caused and `page.wait` can catch what lands later.
       */
      let seen = options.model()
      const note = Effect.gen(function* () {
        const now = options.model()
        if (now === seen) return
        seen = now
        renderRevision += 1
        yield* Effect.forEach([...pending], entry => (renderRevision > entry.after ? Deferred.succeed(entry.gate, undefined) : Effect.void), {
          discard: true,
        })
      })
      /**
       * `page.wait`: resolves on the render past `after`, or when Effect's bounded clock passes with none. The
       * gate and the bound are Effect's own, so a canceled pairing cancels the wait.
       */
      const wait = (input: { readonly after: number; readonly timeoutMs: number }) =>
        Effect.runPromise(
          Effect.gen(function* () {
            if (renderRevision > input.after) return { waited: true, renderRevision }
            const gate = yield* Deferred.make<void>()
            const entry = { after: input.after, gate }
            pending.add(entry)
            yield* Deferred.await(gate).pipe(
              Effect.timeoutOption(Duration.millis(input.timeoutMs)),
              Effect.ensuring(Effect.sync(() => void pending.delete(entry))),
            )

            return { waited: renderRevision > input.after, renderRevision }
          }),
        )
      const dispatch = (messages: ReadonlyArray<ShellMessage>) =>
        Effect.suspend(() => {
          if (!current()) return Effect.void
          const before = options.model()
          return Queue.offerAll(dispatched, messages).pipe(Effect.andThen(applied({ model: options.model, before })), Effect.andThen(note))
        })
      /** The page as a controller: an agent's `page.<name>` call and a person's click take the same path through it. */
      const controller = yield* makeWebUiController({
        model: options.model,
        url: () => globalThis.location.href,
        commands: () => WebCommands.of(pageActions()),
        action: name => pageActions().find(candidate => candidate.name === name),
        messages: options.messages,
        dispatch,
      })

      /**
       * What an agent reads: the page's summary, and the typed frame (`UiSnapshot`) the controller last published --
       * place, overlays, focus, rows, `composerLength` and the revision a command moved to, never the text on screen.
       */
      const state = () => ({ ...stateOf(options.model(), renderRevision, options.registry), frame: Effect.runSync(controller.snapshot()) })
      const page: PageCall<ShellMessage> = {
        dispatch,
        state,
        /** A catalogue command runs through the controller, so an agent's call decodes, checks and settles as a click's. */
        command: ({ id, input }) =>
          controller.run(id, input, { _tag: 'agent', name: 'webmcp' }).pipe(
            Effect.mapError(refused => `${refused.message} ${refused.hint}`),
            Effect.asVoid,
          ),
      }
      const reads = { document: () => globalThis.document, state, renderRevision: () => renderRevision, wait }
      /**
       * The page's tools as they stand now: `page.state`, then every shell action and plugin page command an agent may run
       * (a typed command, called through the controller), then the layout's own actions, which run their Messages.
       */
      const actionTools = () => [
        WebMcpBridge.stateTool(page.state),
        ...shellPageActions(options.messages, options.model).map(action => {
          const command = action.command
          return WebMcpBridge.pageTool(command === undefined ? { action, page } : { action, page, command })
        }),
      ]
      const pageReads = PageReads.readTools(reads)
      // Point at UI: waits on the person's click, so a page action (the click is their consent), not a read.
      const pick = PagePick.tool(reads)
      /** What the tab registers now: page actions and `page.state` under the page actions policy, the reads under their own. */
      const registered = (access: { readonly pageActions: boolean; readonly reads: boolean }) => [
        ...(access.pageActions ? [...actionTools(), pick] : []),
        ...(access.reads ? pageReads : []),
      ]
      const refusal = (message: string): TabResult => ({ _tag: 'Refused', message })
      const run = (dispatch: TabDispatch): Effect.Effect<TabResult, unknown> =>
        Effect.gen(function* () {
          if (!current()) return refusal('The browser session changed or the user revoked pairing.')
          const access = yield* client.invoke(webmcpPage, { origin })
          if (!current() || !access.allowed) return refusal('Pairing is no longer authorized. Pair the tab again.')
          if (dispatch._tag === 'Check') return access.operations ? { _tag: 'Checked' } : refusal('Kernel operations are off for this tab.')
          if (dispatch._tag === 'List') {
            const view = [...new Set(Object.values(options.model().panels.layout.panels).map(panel => panel.kind))]
            const listed = access.operations ? (yield* client.invoke(toolsSurface, { channel: 'webmcp', surface: access.surface, view })).tools : []
            const local = registered(access)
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
          if (!access.pageActions && !access.reads) return refusal('Page actions and page reads are off for this tab.')
          const tool = registered(access).find(tool => tool.name === dispatch.tool)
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
      // The polls are the pairing's heartbeat: each renews it on the server, so it lasts while this tab is open and ends
      // when it is revoked, or the server drops it as abandoned (the poll then fails and the strip says so).
      const work = Stream.fromEffect(Effect.forever(poll)).pipe(Stream.drain)
      /** The render clock: a Model change bumps the render revision whether a page action, a server push or a reply caused it. */
      const watchRenders = Effect.forever(nextFrame().pipe(Effect.andThen(note), Effect.ignore))
      return Stream.concat(
        Stream.make(options.messages.WebMcpPaired({ id: pairing, origin, participant: opened.participant })),
        Stream.merge(Stream.fromQueue(dispatched), Stream.merge(Stream.fromEffect(watchRenders).pipe(Stream.drain), work)),
      )
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(Stream.make(options.messages.WebMcpPairEnded({ error: 'Could not pair this tab. Check WebMCP permissions and try again.' }))),
      ),
    ),
  ).pipe(Stream.catch(() => Stream.make(options.messages.WebMcpPairEnded({ error: 'Tab pairing ended. Pair again to reconnect.' }))))
