import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { ServerStatus, mcpServersList, mcpServersRefresh, mcpServersRemove } from '../contracts.ts'
import { Effect, Layer, Schema } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * The MCP servers section (`plans/ui-parity.md` §4.7, `plans/work/ui-parity.md` W4): `mcp.servers.list` names every
 * configured server with its transport, its state, the operations its tools registered and the last connection error,
 * and `mcp.servers.refresh` reconnects the failed ones and lists their tools again — one server, or all of them.
 * `mcp.servers.remove` removes one, from this section: the operation demands `confirm: true`, so Remove asks the page
 * dialog first (`AskRemoveServer`) and only a person's yes invokes it.
 *
 * Read, reconnect and remove only, and no configuration editor: a server is a command or a URL with headers and
 * environment values, so adding one stays the CLI's `mao mcp add`, which the section names. A half-typed JSON blob in a
 * settings tab is how a credential ends up in a screenshot. An Effect UI island (`effect-ui/island.ts`) opened as a
 * Settings tab.
 */

export const McpServersMessage = UiSchema.TaggedEnum({
  Loaded: { servers: Schema.Array(ServerStatus) },
  Refreshed: { servers: Schema.Array(ServerStatus) },
  ClickedReconnect: { name: Schema.String },
  ClickedRefresh: {},
  ClickedRemove: { name: Schema.String },
  CancelledRemove: {},
  ConfirmedRemove: { name: Schema.String },
  Removed: { name: Schema.String },
  Failed: { message: Schema.String },
})

/** `mcp.servers.list`: the configured servers, connected or not, with the operations their tools registered. */
export class LoadServers extends Command.Service<LoadServers>()('mcp-servers-island/LoadServers', {
  args: {},
  success: McpServersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(mcpServersList, {}).pipe(
          Effect.match({
            onSuccess: servers => McpServersMessage.Loaded({ servers }),
            onFailure: error => McpServersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `mcp.servers.refresh`: reconnect the failed servers and register their tools again; it answers every server's state. */
export class ReconnectServer extends Command.Service<ReconnectServer>()('mcp-servers-island/ReconnectServer', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(mcpServersRefresh, { name }).pipe(
          Effect.match({
            onSuccess: servers => McpServersMessage.Refreshed({ servers }),
            onFailure: error => McpServersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `mcp.servers.refresh` with no name: every server, the connected ones included. */
export class RefreshServers extends Command.Service<RefreshServers>()('mcp-servers-island/RefreshServers', {
  args: {},
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(mcpServersRefresh, {}).pipe(
          Effect.match({
            onSuccess: servers => McpServersMessage.Refreshed({ servers }),
            onFailure: error => McpServersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `mcp.servers.remove`: disconnect one server and unregister its tools' operations. The operation refuses a call
 * without `confirm: true`, and the row only sends this one after its question is answered.
 */
/** Remove asks a person first, in the page dialog: their yes is the only path to `RemoveServer`. */
export class AskRemoveServer extends Command.Service<AskRemoveServer>()('mcp-servers-island/AskRemoveServer', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ name }: { readonly name: string }) =>
        askPerson<typeof McpServersMessage.Type>(dialogs, {
          plugin: 'mcp',
          title: 'Remove this MCP server?',
          body: `${name}: its tools go away; mao mcp add brings it back.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: McpServersMessage.ConfirmedRemove({ name }),
          no: McpServersMessage.CancelledRemove(),
          busy: message => McpServersMessage.Failed({ message }),
        })
    }),
  )
}

export class RemoveServer extends Command.Service<RemoveServer>()('mcp-servers-island/RemoveServer', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(mcpServersRemove, { name, confirm: true }).pipe(
          Effect.match({
            onSuccess: () => McpServersMessage.Removed({ name }),
            onFailure: error => McpServersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 1.5, justifyContent: 'space-between' }),
  name: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  target: css.class({ margin: 0, color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  /** A failed connection is the one thing worth the reader's eye: the server's tools are not there. */
  failure: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  /** The removal question: a sentence beside its two buttons, not an error. */
  loading: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const McpServersModel = Schema.Struct({
  servers: Schema.Array(ServerStatus),
  /** The first `mcp.servers.list` has not answered: the list is unknown, so the view says it is reading. */
  loading: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type McpServersModel = typeof McpServersModel.Type
type ServerRow = typeof ServerStatus.Type

const McpServersDef = Html.component({ name: 'McpServers', model: McpServersModel, message: McpServersMessage, events: IslandEvents })

const toolsText = (row: ServerRow): string => `${row.operations.length} tool(s)`

/** One server: what it is, how it stands, what it gave the agent, and the last thing it said when it failed. */
const serverRow = McpServersDef.fragment((h, model: McpServersModel, row: ServerRow) =>
  h.li
    .key(row.name)
    .class(styles.row)
    .attr('data-mcp-server', row.name)
    .attr('data-mcp-state', row.state)
    .children(
      h.div.class(styles.head).children(h.span.class(styles.name).children(row.name), h.span.class(styles.facts).children(`${row.transport} · ${row.state}`)),
      h.p.class(styles.target).children(row.target),
      h.div
        .class(styles.actions)
        .children(
          h.span.attr('data-mcp-tools', '').class(styles.facts).children(toolsText(row)),
          row.serverInfo === null ? [] : h.span.class(styles.facts).children(`${row.serverInfo.name} ${row.serverInfo.version}`),
        ),
      row.error === null ? [] : h.p.attr('data-mcp-error', '').class(styles.failure).children(row.error),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedReconnect({ name: row.name }) })
          .attr('data-mcp-action', 'reconnect')
          .class(buttonClasses.secondarySm)
          .children('Reconnect'),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedRemove({ name: row.name }) })
          .attr('data-mcp-action', 'remove')
          .class(buttonClasses.secondarySm)
          .children('Remove'),
      ),
    ),
)

/**
 * The rows, or the state that stands in for them: a read in flight, a failed read and an empty list are three states,
 * and only the last one claims there is no server.
 */
const listView = McpServersDef.fragment((h, model: McpServersModel) => {
  if (model.servers.length > 0)
    return h.ul
      .attr('data-mcp-list', '')
      .class(styles.list)
      .children(...model.servers.map(row => serverRow(h, model, row)))
  if (model.error !== '') return []
  if (model.loading) return h.p.attr('data-mcp-loading', '').attr('role', 'status').class(styles.loading).children('Reading the MCP servers…')
  return h.p.attr('data-mcp-empty', '').class(settingsNote).children('No MCP server configured yet: add one from a terminal with mao mcp add.')
})

export const McpServersNoDeps = McpServersDef.make({
  init: $ => $.set({ servers: [], loading: true, notice: '', error: '', busy: false }).run(LoadServers.make()),
  update: {
    Loaded: ($, { servers }) => $.evolve({ servers, loading: false, busy: false, error: '' }),
    // The refresh answers every server's state: the rows are what the pool reports now, never what was asked for.
    Refreshed: ($, { servers }) =>
      $.evolve({
        servers,
        busy: false,
        error: '',
        notice: `Reconnected: ${servers.filter(server => server.state === 'connected').length} of ${servers.length} connected.`,
      }),
    ClickedReconnect: ($, { name }) => $.evolve({ busy: true, notice: '', error: '' }).run(ReconnectServer.make({ name })),
    ClickedRefresh: $ => $.evolve({ busy: true, notice: '', error: '' }).run(RefreshServers.make({})),
    ClickedRemove: ($, { name }) => $.evolve({ notice: '', error: '' }).run(AskRemoveServer.make({ name })),
    CancelledRemove: $ => $.evolve({}),
    ConfirmedRemove: ($, { name }) => $.evolve({ busy: true, notice: '', error: '' }).run(RemoveServer.make({ name })),
    // The removal answered: the row leaves the list at once, and the notice names what is gone.
    Removed: ($, { name }) => $.evolve({ busy: false, error: '', servers: $.model.servers.filter(server => server.name !== name), notice: `Removed ${name}.` }),
    Failed: ($, { message }) => $.evolve({ busy: false, loading: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'mcp-servers-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === ''
          ? h.p.attr('id', 'mcp-servers-error')
          : h.p.attr('id', 'mcp-servers-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'mcp-servers-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        listView(h, model),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedRefresh() })
            .attr('data-action', 'refresh')
            .class(buttonClasses.secondarySm)
            .children('Refresh all'),
        ),
        h.p
          .attr('data-mcp-hint', '')
          .class(settingsNote)
          .children(
            'This section reads, reconnects and removes. Add a server from a terminal with mao mcp add: a command for one that runs here, a URL for one over HTTP.',
          ),
      ),
})

/** MCP servers on Effect UI: the section with its Commands and the one upward event. */
export const McpServers = McpServersNoDeps.pipe(
  Component.provide([
    LoadServers.layer,
    ReconnectServer.layer,
    RefreshServers.layer,
    RemoveServer.layer,
    AskRemoveServer.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export const McpServersEvents = IslandEvents

export default { component: McpServers, events: McpServersEvents } satisfies IslandModule
