import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button, Popover } from '@effect/ui-kit'
import { secretsList } from '@maocode/runtime-contracts/secrets'
import {
  ServerConfig,
  ServerConfigReport,
  ServerStatus,
  mcpServersAdd,
  mcpServersConfig,
  mcpServersDisable,
  mcpServersEnable,
  mcpServersList,
  mcpServersRefresh,
  mcpServersRemove,
} from '../contracts.ts'
import { Effect, Layer, Schema } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel, srOnly, truncate } from '@maocode/web-plugin/design'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@maocode/web-plugin'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { iconMasks } from '@maocode/web-plugin/icons'
import { switchControl } from '@maocode/web-plugin/switch'
import { type FormField, ServerForm, ServerModel } from './server-model.ts'
import { mcpServersSettingsSection } from '../ui-metadata.ts'

/**
 * MCP servers, as dshfiles' quick panel draws them (`~/dev/dshfiles/plugins/@dshfiles/mcp-servers/src/mcp-quick-panel.tsx`,
 * owner round 35 item 7, `docs/research/mcp-servers-composer-2026-12-06.md`): a header with what is connected, a search,
 * the servers failed first (a 32 px transport glyph, the name, one status line, the fix that matches, a ⋯ that opens the
 * details with Edit and Remove), and a footer with Refresh, Manage and Add server.
 *
 * One component, two places (golden rule 15): Settings › MCP servers draws it in the page, and the composer's
 * `/mcp-servers` hangs it above the message box (`thread.composer.popover`), where the slot's `anchor` param names the
 * composer card the kit's Popover places it against. Add and Edit replace the list in place, Raycast's push, so the draft
 * under the popover never moves: a form whose credentials are `secret:` references only, whose Save and connect says what
 * it runs, and whose answer is the connection's result, tools or error. Removal asks the page dialog first.
 */

export const McpServersMessage = UiSchema.TaggedEnum({
  Loaded: { servers: Schema.Array(ServerStatus) },
  Refreshed: { servers: Schema.Array(ServerStatus) },
  ClickedReconnect: { name: Schema.String },
  ClickedSwitch: { name: Schema.String, enabled: Schema.Boolean },
  Switched: { server: ServerStatus },
  ClickedRefresh: {},
  ClickedRemove: { name: Schema.String },
  CancelledRemove: {},
  ConfirmedRemove: { name: Schema.String },
  Removed: { name: Schema.String },
  Failed: { message: Schema.String },
  Searched: { value: Schema.String },
  ToggledDetails: { name: Schema.String },
  ClickedAdd: {},
  ClickedEdit: { name: Schema.String },
  LoadedConfig: { report: ServerConfigReport },
  ChangedField: { field: Schema.Literals(['name', 'commandLine', 'cwd', 'url']), value: Schema.String },
  ChoseTransport: { transport: Schema.Literals(['stdio', 'http']) },
  ChangedRow: { index: Schema.Int, name: Schema.String, reference: Schema.String },
  AddedRow: {},
  RemovedRow: { index: Schema.Int },
  ClickedSave: {},
  Saved: { server: ServerStatus },
  ClickedBack: {},
  ClickedManage: {},
  /** The popover asked to close (Escape, a press outside, ✕). */
  Dismissed: {},
  GotAnchor: { anchor: Schema.String },
  GotAliases: { aliases: Schema.Array(Schema.String) },
})
type McpServersMessage = typeof McpServersMessage.Type

const answered = <A>(onSuccess: (answer: A) => McpServersMessage) =>
  Effect.match({ onSuccess, onFailure: (error: unknown) => McpServersMessage.Failed({ message: describeError(error) }) })

/** `mcp.servers.list`: the configured servers, connected or not, with the operations their tools registered. */
export class LoadServers extends Command.Service<LoadServers>()('mcp-servers-island/LoadServers', {
  args: {},
  success: McpServersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () => client.invoke(mcpServersList, {}).pipe(answered(servers => McpServersMessage.Loaded({ servers })))
    }),
  )
}

/** `mcp.servers.refresh` on one server: reconnect it and register its tools again; it answers every server's state. */
export class ReconnectServer extends Command.Service<ReconnectServer>()('mcp-servers-island/ReconnectServer', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(mcpServersRefresh, { name }).pipe(answered(servers => McpServersMessage.Refreshed({ servers })))
    }),
  )
}

/** `mcp.servers.enable` / `mcp.servers.disable`: the switch, whose answer is how the server stands now. */
export class SwitchServer extends Command.Service<SwitchServer>()('mcp-servers-island/SwitchServer', {
  args: { name: Schema.String, enabled: Schema.Boolean },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: { readonly name: string; readonly enabled: boolean }) =>
        client
          .invoke(input.enabled ? mcpServersEnable : mcpServersDisable, { name: input.name })
          .pipe(answered((server: ServerStatus) => McpServersMessage.Switched({ server })))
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
      return () => client.invoke(mcpServersRefresh, {}).pipe(answered(servers => McpServersMessage.Refreshed({ servers })))
    }),
  )
}

/** Remove asks a person first, in the page dialog: their yes is the only path to `RemoveServer`. */
export class AskRemoveServer extends Command.Service<AskRemoveServer>()('mcp-servers-island/AskRemoveServer', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ name }: { readonly name: string }) =>
        askPerson<McpServersMessage>(dialogs, {
          plugin: 'mcp',
          title: 'Remove this MCP server?',
          body: `${name}: its tools leave every agent, and a sign-in it holds is forgotten. Add it again to bring it back.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: McpServersMessage.ConfirmedRemove({ name }),
          no: McpServersMessage.CancelledRemove(),
          busy: message => McpServersMessage.Failed({ message }),
        })
    }),
  )
}

/** `mcp.servers.remove`, only after the question was answered yes: the operation refuses a call without `confirm: true`. */
export class RemoveServer extends Command.Service<RemoveServer>()('mcp-servers-island/RemoveServer', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(mcpServersRemove, { name, confirm: true }).pipe(answered(() => McpServersMessage.Removed({ name })))
    }),
  )
}

/** `mcp.servers.config` for one server: what Edit starts from, its credentials as references only. */
export class LoadConfig extends Command.Service<LoadConfig>()('mcp-servers-island/LoadConfig', {
  args: { name: Schema.String },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(mcpServersConfig, { name }).pipe(
          Effect.match({
            onSuccess: reports =>
              reports[0] === undefined
                ? McpServersMessage.Failed({ message: `${name} is no longer configured: refresh the list.` })
                : McpServersMessage.LoadedConfig({ report: reports[0] }),
            onFailure: error => McpServersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `mcp.servers.add`, which saves and connects in one step: its answer is the connection, tools or error. */
export class SaveServer extends Command.Service<SaveServer>()('mcp-servers-island/SaveServer', {
  args: { server: ServerConfig, replace: Schema.Boolean },
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: { readonly server: ServerConfig; readonly replace: boolean }) =>
        client.invoke(mcpServersAdd, input).pipe(
          Effect.match({
            onSuccess: server => McpServersMessage.Saved({ server }),
            onFailure: error => McpServersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The composer card the popover hangs from (`thread.composer.popover`'s `anchor`); Settings passes none. */
export class ReadAnchor extends Command.Service<ReadAnchor>()('mcp-servers-island/ReadAnchor', {
  args: {},
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* Effect.serviceOption(IslandParams)
      return () => Effect.succeed(McpServersMessage.GotAnchor({ anchor: params._tag === 'Some' ? (params.value.anchor ?? '') : '' }))
    }),
  )
}

/** The installation's secret aliases (`secrets.list`, names only), offered as the references a row may pick. */
export class LoadAliases extends Command.Service<LoadAliases>()('mcp-servers-island/LoadAliases', {
  args: {},
  success: McpServersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(secretsList, {}).pipe(
          Effect.match({
            onSuccess: report => McpServersMessage.GotAliases({ aliases: report.secrets.map(secret => secret.alias) }),
            // Without the list a person types the reference: the field still takes `secret:ALIAS`.
            onFailure: () => McpServersMessage.GotAliases({ aliases: [] }),
          }),
        )
    }),
  )
}

const FormIssue = Schema.Struct({ field: Schema.Literals(['name', 'commandLine', 'cwd', 'url', 'rows']), message: Schema.String })

const McpServersModel = Schema.Struct({
  servers: Schema.Array(ServerStatus),
  /** The first `mcp.servers.list` has not answered: the list is unknown, so the view says it is reading. */
  loading: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
  search: Schema.String,
  /** The server whose details (⋯) are open, `''` for none. */
  expanded: Schema.String,
  screen: Schema.Literals(['list', 'form', 'result']),
  form: ServerForm,
  issues: Schema.Array(FormIssue),
  /** What Save and connect answered, on the result screen. */
  saved: Schema.NullOr(ServerStatus),
  /** A removal question is open in the page dialog: a press on it is not a press outside the popover. */
  asking: Schema.Boolean,
  /** The composer card's id when the view hangs above the message box; `''` drawn in Settings. */
  anchor: Schema.String,
  aliases: Schema.Array(Schema.String),
})
type McpServersModel = typeof McpServersModel.Type
type ServerRow = typeof ServerStatus.Type

const styles = {
  /** dshfiles' popup: 420 px wide, as tall as the room above the card allows, 8 px corners, a quiet border. */
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    width: 'min(420px, calc(100vw - 24px))',
    maxHeight: 'min(70vh, 36rem, var(--available-height, 36rem))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    // A phone's popover is a bottom sheet, as the model picker's is: the whole width, over the home bar.
    phone: {
      position: 'fixed',
      right: 0,
      left: 0,
      bottom: 0,
      width: 'auto',
      maxHeight: '85dvh',
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      $raw: { paddingBottom: 'env(safe-area-inset-bottom)' },
    },
  }),
  layer: css.class({ position: 'fixed', inset: 0, pointerEvents: 'none', phone: { backgroundColor: 'backdrop', pointerEvents: 'auto' } }),
  /** The Settings section's frame: the same parts, with the page's border. */
  inline: css.class({ display: 'flex', flexDirection: 'column', borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg' }),
  header: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  heading: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }),
  title: css.class({ flex: 'none', margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  searchBox: css.class({ padding: 1, borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' }),
  search: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg-muted',
    _focusWithin: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { minHeight: '44px' },
  }),
  searchInput: css.class({ flex: '1 1 auto', minWidth: 0, borderWidth: 0, outline: 'none', backgroundColor: 'transparent', color: 'fg', fontSize: 'sm' }),
  body: css.class({ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }),
  list: css.class({ margin: 0, paddingBlock: 0, paddingInline: 1.5, listStyle: 'none' }),
  row: css.class({ paddingBlock: 1.25, '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  rowHead: css.class({ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }),
  glyph: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '32px',
    height: '32px',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
  }),
  who: css.class({ display: 'flex', flex: '1 1 auto', flexDirection: 'column', minWidth: 0 }),
  name: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  status: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, margin: 0, minWidth: 0, color: 'fg-muted', fontSize: 'xs' }),
  dot: css.class({
    width: '6px',
    height: '6px',
    flex: 'none',
    borderRadius: 'full',
    backgroundColor: 'fg-subtle',
    '&[data-state="connected"]': { backgroundColor: 'success' },
    '&[data-state="failed"]': { backgroundColor: 'danger' },
    '&[data-state="off"]': { backgroundColor: 'transparent', borderWidth: '1px', borderStyle: 'solid', borderColor: 'fg-subtle' },
  }),
  failure: css.class({ color: 'danger-ink' }),
  actions: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 0.5 }),
  details: css.class({ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 1, $raw: { paddingLeft: '44px' }, phone: { paddingLeft: 0 } }),
  target: css.class({ margin: 0, color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  inlineActions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  empty: css.class({ margin: 0, paddingBlock: 3, paddingInline: 2, textAlign: 'center', color: 'fg-muted', fontSize: 'sm' }),
  footer: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    padding: 1.25,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  footerEnd: css.class({ display: 'flex', alignItems: 'center', gap: 0.5 }),
  messages: css.class({ paddingInline: 2, paddingTop: 1 }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, padding: 2 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'xs', color: 'fg-muted' }),
  /** The reference rows: a group with its legend as a label, not the browser's boxed fieldset. */
  fieldset: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    fontSize: 'xs',
    color: 'fg-muted',
  }),
  legend: css.class({ padding: 0, marginBottom: 0.5 }),
  input: css.class({
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
    '&[aria-invalid="true"]': { borderColor: 'danger' },
    phone: { minHeight: '44px', fontSize: 'md' },
  }),
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  segments: css.class({
    display: 'grid',
    gridAutoColumns: 'minmax(0, 1fr)',
    gridAutoFlow: 'column',
    padding: 0.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
  }),
  segment: css.class({
    minHeight: '28px',
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'sm',
    fontWeight: 'medium',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    '&[aria-checked="true"]': { backgroundColor: 'bg-muted', color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  refRow: css.class({ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr) auto', gap: 0.5, alignItems: 'center' }),
  runs: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  code: css.class({ fontFamily: 'mono', color: 'fg' }),
  result: css.class({ display: 'flex', flexDirection: 'column', gap: 1.25, padding: 2 }),
  resultTitle: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  tools: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  tool: css.class({ paddingInline: 0.75, borderRadius: 'sm', backgroundColor: 'bg-muted', color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs' }),
  icons: {
    terminal: iconMasks.terminal,
    globe: iconMasks.globe,
    search: iconMasks.search,
    close: iconMasks.close,
    dots: iconMasks.dots,
    refresh: iconMasks.refresh,
    settings: iconMasks.settings,
    plus: iconMasks.plus,
    trash: iconMasks.trash,
  },
}

const McpServersDef = Html.component({ name: 'McpServers', model: McpServersModel, message: McpServersMessage, events: IslandEvents })

type H = Parameters<Parameters<typeof McpServersDef.fragment>[0]>[0]

const icon = (h: H, name: keyof typeof styles.icons) => h.span.class(styles.icons[name]).attr('aria-hidden', 'true')

const ghostIcon = (
  h: H,
  options: { readonly label: string; readonly icon: keyof typeof styles.icons; readonly press: McpServersMessage; readonly disabled?: boolean },
) =>
  Button(h, { props: { type: 'button', disabled: options.disabled ?? false }, onPress: options.press })
    .class(classes(buttonClasses.ghost, phoneTargets))
    .attr('aria-label', options.label)
    .attr('data-tip', options.label)
    .children(icon(h, options.icon))

/** The fix a state calls for: a failed or disconnected server reconnects; a connected one needs nothing loud. */
const fixOf = (h: H, model: McpServersModel, row: ServerRow) =>
  row.state === 'connected' || !row.enabled
    ? []
    : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedReconnect({ name: row.name }) })
        .attr('data-mcp-action', 'reconnect')
        .class(classes(buttonClasses.secondarySm, phoneTargets))
        .children('Reconnect')

/** One server: the glyph of its transport, its name, how it stands, the fix, and ⋯ for what it is and what to change. */
const serverRow = McpServersDef.fragment((h, model: McpServersModel, row: ServerRow) => {
  const open = model.expanded === row.name
  const detailsId = `mcp-server-details-${row.name}`
  return h.li
    .key(row.name)
    .class(styles.row)
    .attr('data-mcp-server', row.name)
    .attr('data-mcp-state', row.state)
    .children(
      h.div.class(styles.rowHead).children(
        h.span
          .class(styles.glyph)
          .attr('data-mcp-transport', row.transport)
          .children(icon(h, row.transport === 'stdio' ? 'terminal' : 'globe')),
        h.div.class(styles.who).children(
          h.p.class(classes(styles.name, truncate)).children(row.name),
          h.p
            .class(styles.status)
            .attr('data-mcp-status', '')
            .children(
              h.span
                .class(styles.dot)
                .attr('data-state', row.enabled ? row.state : 'off')
                .attr('aria-hidden', 'true'),
              h.span.class(classes(truncate, row.enabled && row.state === 'failed' && styles.failure)).children(ServerModel.statusLine(row)),
            ),
        ),
        h.div.class(styles.actions).children(
          fixOf(h, model, row),
          Button(h, { props: { type: 'button' }, onPress: McpServersMessage.ToggledDetails({ name: row.name }) })
            .class(classes(buttonClasses.ghost, phoneTargets))
            .attr('data-mcp-action', 'details')
            .attr('aria-label', `More about ${row.name}`)
            .attr('data-tip', 'Details, Edit, Remove')
            .attr('aria-expanded', String(open))
            .attr('aria-controls', detailsId)
            .children(icon(h, 'dots')),
          // dshfiles' enable switch: off keeps the configuration and takes the tools away; the tip names the command.
          h.span
            .attr('data-mcp-switch', row.name)
            .attr('data-tip', `mao mcp ${row.enabled ? 'disable' : 'enable'} ${row.name}`)
            .children(
              switchControl(h, {
                id: `mcp-switch-${row.name}`,
                label: `${row.name} ${row.enabled ? 'on' : 'off'}`,
                checked: row.enabled,
                disabled: model.busy,
                showLabel: false,
                onToggle: McpServersMessage.ClickedSwitch({ name: row.name, enabled: !row.enabled }),
              }),
            ),
        ),
      ),
      open
        ? h.div
            .attr('id', detailsId)
            .class(styles.details)
            .children(
              h.p.class(styles.target).children(row.target),
              row.error === null ? [] : h.p.attr('data-mcp-error', '').class(styles.error).children(row.error),
              h.p
                .class(styles.facts)
                .attr('data-mcp-tools', '')
                .children(
                  [
                    `${row.transport} · ${row.state}`,
                    `${row.operations.length} tool${row.operations.length === 1 ? '' : 's'}`,
                    row.serverInfo === null ? '' : `${row.serverInfo.name} ${row.serverInfo.version}`,
                  ]
                    .filter(part => part !== '')
                    .join(' · '),
                ),
              h.div.class(styles.inlineActions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedEdit({ name: row.name }) })
                  .attr('data-mcp-action', 'edit')
                  .class(classes(buttonClasses.secondarySm, phoneTargets))
                  .children('Edit'),
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedRemove({ name: row.name }) })
                  .attr('data-mcp-action', 'remove')
                  .class(classes(buttonClasses.secondarySm, phoneTargets))
                  .children('Remove'),
              ),
            )
        : [],
    )
})

/**
 * The rows, or the state that stands in for them: a read in flight, a failed read and an empty list are three states,
 * and only the last one claims there is no server.
 */
const listView = McpServersDef.fragment((h, model: McpServersModel) => {
  const shown = ServerModel.matching(ServerModel.sorted(model.servers), model.search)
  if (shown.length > 0)
    return h.ul
      .attr('data-mcp-list', '')
      .class(styles.list)
      .children(...shown.map(row => serverRow(h, model, row)))
  if (model.error !== '' && model.servers.length === 0) return []
  if (model.loading) return h.p.attr('data-mcp-loading', '').attr('role', 'status').class(styles.empty).children('Reading the MCP servers…')
  if (model.servers.length > 0) return h.p.attr('data-mcp-nomatch', '').class(styles.empty).children(`No server matches “${model.search.trim()}”.`)
  return h.p.attr('data-mcp-empty', '').class(styles.empty).children('No MCP server yet. Add one to give agents its tools.')
})

const messages = McpServersDef.fragment((h, model: McpServersModel) =>
  h.div
    .class(model.error === '' && model.notice === '' ? srOnly : styles.messages)
    .children(
      model.error === ''
        ? h.p.attr('id', 'mcp-servers-error')
        : h.p.attr('id', 'mcp-servers-error').attr('role', 'alert').class(inlineError).children(model.error),
      model.notice === '' ? [] : h.p.attr('id', 'mcp-servers-notice').attr('role', 'status').class(settingsNote).children(model.notice),
    ),
)

const header = McpServersDef.fragment((h, model: McpServersModel, title: string) =>
  h.div
    .class(styles.header)
    .children(
      h.div
        .class(styles.heading)
        .children(
          h.h2.class(styles.title).attr('id', 'mcp-servers-title').children(title),
          model.screen === 'list' && !model.loading ? h.span.class(classes(styles.facts, truncate)).children(ServerModel.summary(model.servers)) : null,
        ),
      model.anchor === '' ? null : ghostIcon(h, { label: 'Close', icon: 'close', press: McpServersMessage.Dismissed() }),
    ),
)

const listScreen = McpServersDef.fragment((h, model: McpServersModel) => [
  header(h, model, 'MCP servers'),
  model.servers.length < 2
    ? null
    : h.div.class(styles.searchBox).children(
        h.label.class(styles.search).children(
          icon(h, 'search'),
          h.span.class(srOnly).children('Search MCP servers'),
          h.input
            .attr('id', 'mcp-servers-search')
            .attr('type', 'search')
            .attr('placeholder', 'Search servers…')
            .attr('autocomplete', 'off')
            .class(styles.searchInput)
            .value(model.search)
            .on('input', ({ value }) => McpServersMessage.Searched({ value })),
        ),
      ),
  messages(h, model),
  h.div.class(styles.body).children(listView(h, model)),
  h.div.class(styles.footer).children(
    ghostIcon(h, { label: 'Refresh all', icon: 'refresh', press: McpServersMessage.ClickedRefresh(), disabled: model.busy }),
    h.div.class(styles.footerEnd).children(
      model.anchor === ''
        ? []
        : Button(h, { props: { type: 'button' }, onPress: McpServersMessage.ClickedManage() })
            .attr('data-action', 'manage')
            .class(classes(buttonClasses.ghost, phoneTargets))
            .children(icon(h, 'settings'), 'Manage'),
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedAdd() })
        .attr('data-action', 'add')
        .class(classes(buttonClasses.primarySm, phoneTargets))
        .children(icon(h, 'plus'), 'Add server'),
    ),
  ),
])

const issueOf = (model: McpServersModel, field: FormField) => model.issues.find(issue => issue.field === field)?.message ?? ''

const fieldError = (h: H, model: McpServersModel, field: FormField) => {
  const message = issueOf(model, field)
  return message === '' ? [] : h.span.attr('id', `mcp-form-${field}-error`).attr('data-mcp-issue', field).class(inlineError).children(message)
}

const textField = (
  h: H,
  model: McpServersModel,
  options: {
    readonly field: 'name' | 'commandLine' | 'cwd' | 'url'
    readonly label: string
    readonly value: string
    readonly placeholder: string
    readonly mono?: boolean
    readonly disabled?: boolean
  },
) =>
  h.label.class(styles.field).children(
    options.label,
    h.input
      .attr('id', `mcp-form-${options.field}`)
      .attr('type', 'text')
      .attr('autocomplete', 'off')
      .attr('spellcheck', 'false')
      .attr('placeholder', options.placeholder)
      .attr('aria-invalid', String(issueOf(model, options.field) !== ''))
      .attr('disabled', options.disabled === true ? '' : undefined)
      .class(classes(styles.input, options.mono === true && styles.mono))
      .value(options.value)
      .on('input', ({ value }) => McpServersMessage.ChangedField({ field: options.field, value })),
    fieldError(h, model, options.field),
  )

/** What Save and connect starts, said before it runs (VS Code's MCP trust): the program and its arguments, or the address. */
const runsLine = (form: typeof ServerForm.Type): string => {
  if (form.transport === 'http') return form.url.trim() === '' ? '' : `Connects to ${form.url.trim()}`
  const parsed = ServerModel.parseCommandLine(form.commandLine)
  return parsed._tag === 'Parsed' ? `Runs ${ServerModel.formatCommandLine(parsed.argv)} on the maocode server` : ''
}

const formScreen = McpServersDef.fragment((h, model: McpServersModel) => {
  const form = model.form
  const what = form.transport === 'stdio' ? 'Environment' : 'Headers'
  const runs = runsLine(form)
  return [
    header(h, model, form.mode === 'add' ? 'Add an MCP server' : `Edit ${form.name}`),
    messages(h, model),
    h.div.class(styles.body).children(
      h.form
        .attr('id', 'mcp-server-form')
        .class(styles.form)
        .on('submit', McpServersMessage.ClickedSave())
        .children(
          h.div
            .class(styles.segments)
            .attr('role', 'radiogroup')
            .attr('aria-label', 'How it runs')
            .children(
              ...(
                [
                  ['http', 'URL'],
                  ['stdio', 'Command'],
                ] as const
              ).map(([transport, label]) =>
                h.button
                  .attr('type', 'button')
                  .attr('role', 'radio')
                  .attr('data-mcp-transport-choice', transport)
                  .attr('aria-checked', String(form.transport === transport))
                  .class(styles.segment)
                  .on('click', McpServersMessage.ChoseTransport({ transport }))
                  .children(label),
              ),
            ),
          textField(h, model, {
            field: 'name',
            label: 'Name',
            value: form.name,
            placeholder: 'github',
            mono: true,
            disabled: form.mode === 'edit',
          }),
          form.transport === 'http'
            ? textField(h, model, { field: 'url', label: 'Address', value: form.url, placeholder: 'https://mcp.example.com/mcp', mono: true })
            : [
                textField(h, model, {
                  field: 'commandLine',
                  label: 'Command',
                  value: form.commandLine,
                  placeholder: 'npx -y @modelcontextprotocol/server-filesystem /work',
                  mono: true,
                }),
                textField(h, model, { field: 'cwd', label: 'Working folder (optional)', value: form.cwd, placeholder: '/absolute/path', mono: true }),
              ],
          h.fieldset.class(styles.fieldset).children(
            h.legend.class(styles.legend).children(`${what} (secret references)`),
            ...form.rows.map((row, index) =>
              h.div
                .key(`row-${index}`)
                .class(styles.refRow)
                .attr('data-mcp-ref-row', String(index))
                .children(
                  h.input
                    .attr('type', 'text')
                    .attr('aria-label', form.transport === 'stdio' ? 'Variable name' : 'Header name')
                    .attr('data-mcp-ref-name', '')
                    .attr('placeholder', form.transport === 'stdio' ? 'GITHUB_TOKEN' : 'Authorization')
                    .attr('autocomplete', 'off')
                    .attr('spellcheck', 'false')
                    .class(classes(styles.input, styles.mono))
                    .value(row.name)
                    .on('input', ({ value }) => McpServersMessage.ChangedRow({ index, name: value, reference: row.reference })),
                  h.input
                    .attr('type', 'text')
                    .attr('aria-label', `Secret reference for ${row.name === '' ? 'this row' : row.name}`)
                    .attr('placeholder', form.plain.includes(row.name) ? 'stored as plain text: pick secret:ALIAS' : 'secret:ALIAS')
                    .attr('list', 'mcp-secret-aliases')
                    .attr('autocomplete', 'off')
                    .attr('spellcheck', 'false')
                    .attr('data-secret-input', 'reference')
                    .class(classes(styles.input, styles.mono))
                    .value(row.reference)
                    .on('input', ({ value }) => McpServersMessage.ChangedRow({ index, name: row.name, reference: value })),
                  ghostIcon(h, { label: `Remove ${row.name === '' ? 'this row' : row.name}`, icon: 'trash', press: McpServersMessage.RemovedRow({ index }) }),
                ),
            ),
            h.datalist.attr('id', 'mcp-secret-aliases').children(...model.aliases.map(alias => h.option.key(alias).attr('value', `secret:${alias}`))),
            h.div.children(
              Button(h, { props: { type: 'button' }, onPress: McpServersMessage.AddedRow() })
                .attr('data-action', 'add-row')
                .class(classes(buttonClasses.ghost, phoneTargets))
                .children(icon(h, 'plus'), form.transport === 'stdio' ? 'Add a variable' : 'Add a header'),
            ),
            fieldError(h, model, 'rows'),
          ),
          runs === '' ? [] : h.p.attr('data-mcp-runs', '').class(styles.runs).children(runs),
        ),
    ),
    h.div.class(styles.footer).children(
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedBack() })
        .attr('data-action', 'back')
        .class(classes(buttonClasses.ghost, phoneTargets))
        .children('Cancel'),
      Button(h, { props: { type: 'submit', disabled: model.busy }, onPress: McpServersMessage.ClickedSave() })
        .attr('data-action', 'save')
        .attr('form', 'mcp-server-form')
        .class(classes(buttonClasses.primarySm, phoneTargets))
        .children(model.busy ? 'Connecting…' : 'Save and connect'),
    ),
  ]
})

/** What Save and connect answered: the tools the server gave, or that it was saved and could not connect, and why. */
const resultScreen = McpServersDef.fragment((h, model: McpServersModel) => {
  const saved = model.saved
  if (saved === null) return []
  const connected = saved.state === 'connected'
  return [
    header(h, model, saved.name),
    messages(h, model),
    h.div.class(styles.body).children(
      h.div
        .class(styles.result)
        .attr('data-mcp-result', saved.state)
        .attr('role', 'status')
        .children(
          h.p
            .class(styles.resultTitle)
            .children(
              h.span.class(styles.dot).attr('data-state', saved.state).attr('aria-hidden', 'true'),
              connected ? ServerModel.statusLine(saved) : 'Saved · it could not connect',
            ),
          connected
            ? h.ul.class(styles.tools).children(...ServerModel.toolNames(saved).map(tool => h.li.key(tool).class(styles.tool).children(tool)))
            : h.p
                .attr('data-mcp-error', '')
                .class(styles.error)
                .children(saved.error ?? 'The server did not answer.'),
          connected
            ? []
            : h.div.class(styles.inlineActions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedReconnect({ name: saved.name }) })
                  .attr('data-mcp-action', 'reconnect')
                  .class(classes(buttonClasses.secondarySm, phoneTargets))
                  .children('Retry'),
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedEdit({ name: saved.name }) })
                  .attr('data-mcp-action', 'edit')
                  .class(classes(buttonClasses.secondarySm, phoneTargets))
                  .children('Edit'),
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: McpServersMessage.ClickedRemove({ name: saved.name }) })
                  .attr('data-mcp-action', 'remove')
                  .class(classes(buttonClasses.secondarySm, phoneTargets))
                  .children('Remove'),
              ),
        ),
    ),
    h.div.class(styles.footer).children(
      h.span,
      Button(h, { props: { type: 'button' }, onPress: McpServersMessage.ClickedBack() })
        .attr('data-action', 'done')
        .class(classes(buttonClasses.primarySm, phoneTargets))
        .children('Done'),
    ),
  ]
})

const content = McpServersDef.fragment((h, model: McpServersModel) => {
  if (model.screen === 'form') return formScreen(h, model)
  if (model.screen === 'result') return resultScreen(h, model)
  return listScreen(h, model)
})

/** A server in the list replaced by what the pool answered for it, or added when it is new. */
const withServer = (servers: ReadonlyArray<ServerRow>, server: ServerRow) =>
  servers.some(row => row.name === server.name) ? servers.map(row => (row.name === server.name ? server : row)) : [...servers, server]

const closed = IslandEvents.RunCommand({ command: 'composer.popover', input: { item: '' } })

export const McpServersNoDeps = McpServersDef.make({
  init: $ =>
    $.set({
      servers: [],
      loading: true,
      notice: '',
      error: '',
      busy: false,
      search: '',
      expanded: '',
      screen: 'list',
      form: ServerModel.blankForm(),
      issues: [],
      saved: null,
      asking: false,
      anchor: '',
      aliases: [],
    }).run(ReadAnchor.make(), LoadServers.make()),
  update: {
    GotAnchor: ($, { anchor }) => $.evolve({ anchor }),
    GotAliases: ($, { aliases }) => $.evolve({ aliases }),
    Loaded: ($, { servers }) => $.evolve({ servers, loading: false, busy: false, error: '' }),
    // The refresh answers every server's state: the rows are what the pool reports now, never what was asked for.
    Refreshed: ($, { servers }) => {
      const saved = $.model.saved
      return $.evolve({
        servers,
        busy: false,
        error: '',
        saved: saved === null ? null : (servers.find(server => server.name === saved.name) ?? saved),
        notice: `Reconnected: ${servers.filter(server => server.state === 'connected').length} of ${servers.length} connected.`,
      })
    },
    ClickedReconnect: ($, { name }) => $.evolve({ busy: true, notice: '', error: '' }).run(ReconnectServer.make({ name })),
    ClickedRefresh: $ => $.evolve({ busy: true, notice: '', error: '' }).run(RefreshServers.make({})),
    ClickedSwitch: ($, { name, enabled }) => $.evolve({ busy: true, notice: '', error: '' }).run(SwitchServer.make({ name, enabled })),
    Switched: ($, { server }) =>
      $.evolve({
        busy: false,
        servers: withServer($.model.servers, server),
        notice: server.enabled ? `${server.name} is on: ${ServerModel.statusLine(server)}.` : `${server.name} is off: its tools are gone until you turn it on.`,
      }),
    ClickedRemove: ($, { name }) => $.evolve({ notice: '', error: '', asking: true }).run(AskRemoveServer.make({ name })),
    CancelledRemove: $ => $.evolve({ asking: false }),
    ConfirmedRemove: ($, { name }) => $.evolve({ busy: true, notice: '', error: '', asking: false }).run(RemoveServer.make({ name })),
    // The removal answered: the row leaves the list at once, and the notice names what is gone.
    Removed: ($, { name }) =>
      $.evolve({
        busy: false,
        error: '',
        servers: $.model.servers.filter(server => server.name !== name),
        notice: `Removed ${name}.`,
        screen: 'list',
        saved: null,
        expanded: '',
      }),
    Failed: ($, { message }) => $.evolve({ busy: false, loading: false, asking: false, error: message }),
    Searched: ($, { value }) => $.evolve({ search: value }),
    ToggledDetails: ($, { name }) => $.evolve({ expanded: $.model.expanded === name ? '' : name }),
    ClickedAdd: $ =>
      $.evolve({ screen: 'form', form: ServerModel.blankForm(), issues: [], notice: '', error: '' }).run(
        ...($.model.aliases.length === 0 ? [LoadAliases.make()] : []),
      ),
    ClickedEdit: ($, { name }) =>
      $.evolve({ busy: true, notice: '', error: '' }).run(LoadConfig.make({ name }), ...($.model.aliases.length === 0 ? [LoadAliases.make()] : [])),
    LoadedConfig: ($, { report }) => $.evolve({ busy: false, screen: 'form', form: ServerModel.formOf(report), issues: [] }),
    ChangedField: ($, { field, value }) =>
      $.evolve({ form: { ...$.model.form, [field]: value }, issues: $.model.issues.filter(issue => issue.field !== field) }),
    ChoseTransport: ($, { transport }) => $.evolve({ form: { ...$.model.form, transport }, issues: [] }),
    ChangedRow: ($, { index, name, reference }) =>
      $.evolve({
        form: { ...$.model.form, rows: $.model.form.rows.map((row, at) => (at === index ? { name, reference } : row)) },
        issues: $.model.issues.filter(issue => issue.field !== 'rows'),
      }),
    AddedRow: $ => $.evolve({ form: { ...$.model.form, rows: [...$.model.form.rows, { name: '', reference: '' }] } }),
    RemovedRow: ($, { index }) =>
      $.evolve({
        form: { ...$.model.form, rows: $.model.form.rows.filter((_, at) => at !== index) },
        issues: $.model.issues.filter(issue => issue.field !== 'rows'),
      }),
    ClickedSave: $ => {
      if ($.model.busy) return $.evolve({})
      const checked = ServerModel.configOf($.model.form)
      if (checked._tag === 'Invalid') return $.evolve({ issues: checked.issues })
      return $.evolve({ busy: true, issues: [], error: '', notice: '' }).run(SaveServer.make({ server: checked.config, replace: $.model.form.mode === 'edit' }))
    },
    Saved: ($, { server }) => $.evolve({ busy: false, screen: 'result', saved: server, servers: withServer($.model.servers, server), expanded: '' }),
    ClickedBack: $ => $.evolve({ screen: 'list', saved: null, issues: [], error: '', notice: '' }),
    ClickedManage: $ => $.emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: `plugin:${mcpServersSettingsSection.id}` } })),
    // A press on the removal question is outside the popover: it stays until the question is answered.
    Dismissed: $ => ($.model.asking ? $.evolve({}) : $.emit(closed)),
  },
  view: (h, model) =>
    model.anchor === ''
      ? h.section
          .attr('id', 'mcp-servers-panel')
          .attr('aria-busy', String(model.busy))
          .attr('aria-labelledby', 'mcp-servers-title')
          .class(classes(settingsPanel, phoneTargets))
          .children(h.div.class(styles.inline).children(content(h, model)))
      : // The kit's Popover, against the composer card in the top layer (as the model picker): Escape and a press outside
        // ask to close; a phone gets the bottom sheet over a dimmed page.
        Popover(h, {
          key: 'mcp-servers-popover',
          props: {
            open: true,
            id: 'mcp-servers-popover',
            anchor: model.anchor,
            side: 'top',
            align: 'start',
            sideOffset: 8,
            collisionPadding: 8,
            collisionAvoidance: { side: 'flip', align: 'shift' },
          },
          onEmit: { RequestedOpen: () => undefined, RequestedClose: () => McpServersMessage.Dismissed(), Settled: () => undefined },
          view: popover =>
            h.div
              .attr('id', 'mcp-servers-layer')
              .children(
                popover
                  .portal(h.dialog)
                  ?.children(
                    popover.backdrop(h.div.class(styles.layer)),
                    popover
                      .positioner(h.div)
                      .children(
                        popover
                          .popup(h.div)
                          .attr('id', 'mcp-servers-panel')
                          .attr('aria-busy', String(model.busy))
                          .attr('aria-labelledby', 'mcp-servers-title')
                          .class(styles.popup)
                          .children(content(h, model)),
                      ),
                  ),
              ),
        }),
})

/** MCP servers on Effect UI: the view with its Commands and the upward events (close, Manage). */
export const McpServers = McpServersNoDeps.pipe(
  Component.provide([
    LoadServers.layer,
    ReconnectServer.layer,
    SwitchServer.layer,
    RefreshServers.layer,
    RemoveServer.layer,
    LoadConfig.layer,
    SaveServer.layer,
    ReadAnchor.layer,
    LoadAliases.layer,
    AskRemoveServer.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export const McpServersEvents = IslandEvents

export default { component: McpServers, events: McpServersEvents } satisfies IslandModule
