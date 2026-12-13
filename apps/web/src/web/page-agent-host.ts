import type { PageAgentHost, PageController } from '@notrecode/webmcp/web/page-agent'
import { Effect, type Schema } from 'effect'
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
 * The shell as the WebMCP glue (`@notrecode/webmcp/web/page-agent`) reads it: its Model, its page actions and its
 * controller. Loaded with that glue only, so the page's entry carries neither.
 */
export const pageAgentHost = (options: {
  readonly messages: ShellMessages
  readonly model: () => ShellModel
  /** The page's registry, whose kinds `page.state` lists. */
  readonly registry: ShellRegistry
}): PageAgentHost<ShellMessage, ShellModel> => ({
  model: options.model,
  holds: pairing => options.model().webmcpPairing?.id === pairing && options.model().status === 'connected',
  autoPairing: () => options.model().webmcpAuto === 'pairing',
  openKinds: () => Object.values(options.model().panels.layout.panels).map(panel => panel.kind),
  actions: () => shellPageActions(options.messages, options.model),
  controller: dispatch =>
    makeWebUiController({
      model: options.model,
      url: () => globalThis.location.href,
      commands: () => WebCommands.of(pageActions()),
      action: name => pageActions().find(candidate => candidate.name === name),
      messages: options.messages,
      dispatch,
    }).pipe(
      Effect.map((controller): PageController => ({
        /**
         * What an agent reads: the page's summary, and the typed frame (`UiSnapshot`) the controller last published --
         * place, overlays, focus, rows, `composerLength` and the revision a command moved to, never the text on screen.
         */
        state: (renderRevision: number): Schema.Json => ({
          ...stateOf(options.model(), renderRevision, options.registry),
          frame: Effect.runSync(controller.snapshot()),
        }),
        run: call =>
          controller.run(call.id, call.input, { _tag: 'agent', name: 'webmcp' }).pipe(
            Effect.mapError(refused => `${refused.message} ${refused.hint}`),
            Effect.asVoid,
          ),
      })),
    ),
  paired: pairing => options.messages.WebMcpPaired(pairing),
  ended: error => options.messages.WebMcpPairEnded({ error }),
})
