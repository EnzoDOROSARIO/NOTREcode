import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  Portal,
  PortalEvent,
  PortalListed,
  portalsAudit,
  portalsClose,
  portalsExtend,
  portalsLink,
  portalsList,
  portalsOpen,
  portalsTicket,
} from '../contracts.ts'
import { Process, processesList } from '@maocode/processes/contracts'
import { Clock, Effect, Layer, Schema, Stream } from 'effect'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { SelectField } from '@maocode/web-plugin/select-field'
import { copyText } from '@maocode/web-plugin/clipboard'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { ThreadId, islandParams } from '@maocode/web-plugin/island-params'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * The Portals panel (`plans/portals.md` §2.9): one thread's local ports, each reachable by everyone who may read the
 * thread until it expires. Open one on a port or on a process this installation runs (`processes.list`), extend it,
 * close it behind a confirmation, open it in a browser tab through `portals.ticket`, or copy the `mao-portal:` link a
 * teammate attaches. Its Audit tab reads the trail behind `portals.audit`: who opened, connected to, extended and closed
 * each portal, and when. An Effect UI island (`effect-ui/island.ts`) whose `threadId` is a panel param (`IslandParams`):
 * two panels of two threads read their own portals. A subscription re-reads `portals.list` while the panel is open, so
 * the time each portal has left stays true and an expiry shows up without a reload.
 */

/** The panel's two tabs: this thread's portals, and the trail behind `portals.audit`. */
const PortalsTab = Schema.Literals(['portals', 'audit'])

/** How often the panel re-reads its list: the time left is rounded to minutes, so half a minute is close enough. */
const refreshMillis = 30_000

/** The lifetimes the form and the extend action offer, in seconds: one hour, the default, and a day. */
const lifetimes = [
  { seconds: 3_600, label: '1 h' },
  { seconds: 28_800, label: '8 h' },
  { seconds: 86_400, label: '24 h' },
] as const

const defaultLifetime = 28_800

/** `3600` reads as `1 h`, `604800` as `7 d`: a lifetime in the words a person gave it. */
const durationLabel = (seconds: number): string => {
  if (seconds % 86_400 === 0) return `${seconds / 86_400} d`
  if (seconds % 3_600 === 0) return `${seconds / 3_600} h`
  return `${Math.round(seconds / 60)} min`
}

/** The setting that bounds an extend without an approval: what a preset past it names. */
const maxTtlKey = 'portals.maxTtlSeconds'

/** The one-press lifetimes the extend confirmation offers, the longest only when this installation said which. */
const presetsOf = (maxTtlSeconds: number) => [
  { seconds: 3_600, label: '+1 h' },
  { seconds: 86_400, label: '+1 day' },
  ...(maxTtlSeconds > 0 ? [{ seconds: maxTtlSeconds, label: `To the maximum (${durationLabel(maxTtlSeconds)})` }] : []),
]

/** Past `portals.maxTtlSeconds` an extend is a person's decision, and the panel asks for the setting, not an approval. */
const pastMaximum = (maxTtlSeconds: number, seconds: number): boolean => maxTtlSeconds > 0 && seconds > maxTtlSeconds

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65_535 }))

export const PortalsMessage = UiSchema.TaggedEnum({
  /** `maxTtlSeconds` is `portals.maxTtlSeconds` as the list's read found it; left out when that read could not. */
  Loaded: { threadId: Schema.String, portals: Schema.Array(PortalListed), now: Schema.Number, maxTtlSeconds: Schema.optionalKey(Schema.Number) },
  /** The processes the form can open on: an empty list with an `error` keeps the port field usable. */
  LoadedProcesses: { processes: Schema.Array(Process), error: Schema.String },
  TypedPort: { value: Schema.String },
  TypedTitle: { value: Schema.String },
  SelectedProcess: { value: Schema.String },
  SelectedLifetime: { value: Schema.String },
  ClickedOpen: {},
  Opened: { portal: Portal },
  ClickedExtend: { id: Schema.String },
  /** A preset in the confirmation: the confirmation is the ask, so this press extends at once. */
  ClickedExtendTo: { id: Schema.String, ttlSeconds: Schema.Int },
  ClickedClose: { id: Schema.String },
  Cancelled: {},
  Confirmed: {},
  Extended: { portal: Portal },
  Closed: { portal: Portal },
  ClickedTicket: { id: Schema.String },
  Ticked: { id: Schema.String, url: Schema.String, openedTab: Schema.Boolean },
  ClickedLink: { id: Schema.String },
  Linked: { id: Schema.String, link: Schema.String, copied: Schema.Boolean },
  /** A tab press: the audit trail is read when its tab is opened, never on every portal tick. */
  SelectedTab: { tab: PortalsTab },
  LoadedAudit: { events: Schema.Array(PortalEvent) },
  AuditFailed: { message: Schema.String },
  /** The panel was opened without its `threadId` param: its one line is the hint that names it. */
  Refused: { hint: Schema.String },
  Failed: { message: Schema.String },
})

/** The parameters this panel reads: the thread whose portals they are. */
const ThreadParams = Schema.Struct({ threadId: ThreadId })

/**
 * `portals.list` for the panel's own thread, with the read's clock so the time left is a model value, not a render, and
 * `portals.maxTtlSeconds` beside it so an extend preset knows the longest lifetime this installation allows.
 */
/** What `config.get` answers, read by id so the panel needs no dependency on the config plugin. */
const ConfiguredValue = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) })

export class LoadPortals extends Command.Service<LoadPortals>()('portals-island/LoadPortals', {
  args: {},
  success: PortalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // The panel's params are fixed when its host builds this layer: the panel is refused here, not retried later.
      const params = yield* IslandParams
      /** A run whose config is off reads no maximum: the presets then offer the two fixed lifetimes and no more. */
      const limit = client.invokeById('config.get', { key: maxTtlKey }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ConfiguredValue)),
        Effect.map(result => {
          const value = result.settings[0]?.value
          return typeof value === 'number' ? value : 0
        }),
        Effect.catch(() => Effect.succeed(0)),
      )
      return () =>
        islandParams(ThreadParams).pipe(
          Effect.provideService(IslandParams, params),
          Effect.flatMap(({ threadId }) =>
            Effect.all(
              { portals: client.invoke(portalsList, { thread: threadId }), maxTtlSeconds: limit, now: Clock.currentTimeMillis },
              { concurrency: 'unbounded' },
            ).pipe(
              Effect.map(({ portals, maxTtlSeconds, now }) => PortalsMessage.Loaded({ threadId, portals, now, maxTtlSeconds })),
              Effect.match({
                onSuccess: message => message,
                onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
              }),
            ),
          ),
          Effect.catchTag('maocode/web/IslandParamsInvalid', error => Effect.succeed(PortalsMessage.Refused({ hint: error.hint }))),
        )
    }),
  )
}

/** `processes.list`: the processes a portal can open on. A server that does not expose it says so and keeps the port. */
export class LoadProcesses extends Command.Service<LoadProcesses>()('portals-island/LoadProcesses', {
  args: {},
  success: PortalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(processesList, {}).pipe(
          Effect.match({
            onSuccess: processes => PortalsMessage.LoadedProcesses({ processes, error: '' }),
            onFailure: error => PortalsMessage.LoadedProcesses({ processes: [], error: describeError(error) }),
          }),
        )
    }),
  )
}

/** `portals.audit`: who opened, connected to, extended and closed this thread's portals, and when. Needs `manage`. */
export class LoadAudit extends Command.Service<LoadAudit>()('portals-island/LoadAudit', {
  args: {},
  success: PortalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      return () =>
        islandParams(ThreadParams).pipe(
          Effect.provideService(IslandParams, params),
          Effect.flatMap(({ threadId }) =>
            client.invoke(portalsAudit, { thread: threadId }).pipe(
              Effect.match({
                onSuccess: events => PortalsMessage.LoadedAudit({ events }),
                onFailure: error => PortalsMessage.AuditFailed({ message: describeError(error) }),
              }),
            ),
          ),
          Effect.catchTag('maocode/web/IslandParamsInvalid', error => Effect.succeed(PortalsMessage.Refused({ hint: error.hint }))),
        )
    }),
  )
}

/** `portals.open`: a local port of this machine, probed first, which the thread's readers may reach until it expires. */

export class OpenPortal extends Command.Service<OpenPortal>()('portals-island/OpenPortal', {
  args: {
    thread: Schema.String,
    port: Schema.optionalKey(Port),
    process: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
    ttlSeconds: Schema.Int,
  },
  success: PortalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (args: { readonly thread: string; readonly port?: number; readonly process?: string; readonly title?: string; readonly ttlSeconds: number }) =>
        client.invoke(portalsOpen, args).pipe(
          Effect.match({
            onSuccess: portal => PortalsMessage.Opened({ portal }),
            onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `portals.extend`: push the expiry out from now; never backwards, and past the maximum a person is asked first. */
export class ExtendPortal extends Command.Service<ExtendPortal>()('portals-island/ExtendPortal', {
  args: { portal: Schema.String, ttlSeconds: Schema.Int },
  success: PortalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ portal, ttlSeconds }: { readonly portal: string; readonly ttlSeconds: number }) =>
        client.invoke(portalsExtend, { portal, ttlSeconds }).pipe(
          Effect.match({
            onSuccess: extended => PortalsMessage.Extended({ portal: extended }),
            onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `portals.close`: ends every open channel at once, so the contract only takes a confirmed call. */
/** Close asks first: a person answers it in the page dialog, and their answer is `Confirmed` or `Cancelled`. */
export class AskConfirm extends Command.Service<AskConfirm>()('portals-island/AskConfirm', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String, danger: Schema.Boolean },
  success: PortalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({
        title,
        body,
        confirmLabel,
        danger,
      }: {
        readonly title: string
        readonly body: string
        readonly confirmLabel: string
        readonly danger: boolean
      }) =>
        askPerson<typeof PortalsMessage.Type>(dialogs, {
          plugin: 'portals',
          title,
          body,
          confirmLabel,
          tone: danger ? 'danger' : 'primary',
          yes: PortalsMessage.Confirmed(),
          no: PortalsMessage.Cancelled(),
          busy: message => PortalsMessage.Failed({ message }),
        })
    }),
  )
}

export class ClosePortal extends Command.Service<ClosePortal>()('portals-island/ClosePortal', {
  args: { id: Schema.String },
  success: PortalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(portalsClose, { id, confirm: true }).pipe(
          Effect.match({
            onSuccess: portal => PortalsMessage.Closed({ portal }),
            onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Opens `url` in a new tab and says whether the browser took it: a pop-up blocker answers null. */
const openTab = (url: string): boolean => {
  const opened = globalThis.open?.(url, '_blank')
  if (opened === null || opened === undefined) return false
  // The portal's origin must not reach back into the shell through `window.opener`.
  opened.opener = null
  return true
}

/** `portals.ticket`: a single-use gateway URL for a browser, valid for 60 seconds after it is minted. */
export class MintTicket extends Command.Service<MintTicket>()('portals-island/MintTicket', {
  args: { id: Schema.String },
  success: PortalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(portalsTicket, { id }).pipe(
          Effect.map(({ url }) => PortalsMessage.Ticked({ id, url, openedTab: openTab(url) })),
          Effect.match({
            onSuccess: message => message,
            onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `portals.link`: the `mao-portal:` link another installation attaches with `mao portals attach`. */
export class CopyLink extends Command.Service<CopyLink>()('portals-island/CopyLink', {
  args: { id: Schema.String },
  success: PortalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(portalsLink, { id }).pipe(
          Effect.flatMap(({ link }) => Effect.map(copyText(link), copied => PortalsMessage.Linked({ id, link, copied }))),
          Effect.match({
            onSuccess: message => message,
            onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  tabs: css.class({ display: 'flex', gap: 0.5, paddingBottom: 0.5, borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' }),
  tab: css.class({
    minHeight: '32px',
    paddingInline: 1.5,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  form: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.5,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  fields: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1.5 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
  }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  auditLine: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  link: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere' }),
  confirm: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
}

const PortalsModel = Schema.Struct({
  threadId: Schema.String,
  portals: Schema.Array(PortalListed),
  processes: Schema.Array(Process),
  processesError: Schema.String,
  now: Schema.Number,
  /** Which of the two tabs is drawn: the list and the form, or the trail behind them. */
  tab: PortalsTab,
  /** The trail `portals.audit` answered: newest first, a participant and the carrier they came in on, never a ticket. */
  trail: Schema.Array(PortalEvent),
  auditError: Schema.String,
  /** `portals.maxTtlSeconds`, or `0` when the list's read could not find it: no preset then claims a maximum. */
  maxTtlSeconds: Schema.Number,
  port: Schema.String,
  process: Schema.String,
  title: Schema.String,
  lifetime: Schema.String,
  /** `close:<id>` or `extend:<id>` while that row waits for its confirmation; empty when none does. */
  pending: Schema.String,
  notice: Schema.String,
  /** The link the last Copy link read, kept in the panel so it can be copied by hand. */
  link: Schema.String,
  /** The hint of the refusal a panel opened without its `threadId` param draws, `''` while it has one. */
  refusal: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type PortalsModel = typeof PortalsModel.Type
type PortalRow = typeof PortalListed.Type

const PortalsDef = Html.component({ name: 'Portals', model: PortalsModel, message: PortalsMessage, events: IslandEvents })

/** `2026-11-26 18:02` in UTC: the same moment in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What a portal has left, in the user's words: `closed` and `expired` are states, not remaining time. */
const left = (row: PortalRow, now: number): string => {
  if (row.closedAt !== null) return 'closed'
  if (row.expiresAt <= now) return 'expired'
  const minutes = Math.floor((row.expiresAt - now) / 60_000)
  const hours = Math.floor(minutes / 60)
  return hours === 0 ? `${minutes} min left` : `${hours} h ${minutes % 60} min left`
}

const lifetimeOf = (seconds: string): string => lifetimes.find(lifetime => String(lifetime.seconds) === seconds)?.label ?? '8 h'

const portValue = (value: string): number | undefined => {
  if (!/^\d{1,5}$/u.test(value)) return undefined
  const port = Number(value)
  return port >= 1024 && port <= 65_535 ? port : undefined
}

/** The portal's one-line facts: its state, whose machine it is, and what it carries when the caller may see it. */
const facts = (row: PortalRow): string =>
  [row.status, row.owner, row.port === undefined ? undefined : `127.0.0.1:${row.port}`, row.process ?? undefined].filter(fact => fact !== undefined).join(' · ')

/** What the form would open with: a port, or the process whose exported port the plugin resolves. */
const openArguments = (model: PortalsModel) => {
  const title = model.title.trim() === '' ? {} : { title: model.title.trim() }
  const ttlSeconds = Number(model.lifetime)
  if (model.process !== '') return { thread: model.threadId, process: model.process, ttlSeconds, ...title }
  const port = portValue(model.port)
  return port === undefined ? undefined : { thread: model.threadId, port, ttlSeconds, ...title }
}

const confirmation = (model: PortalsModel): { readonly kind: 'close' | 'extend'; readonly id: string } | undefined => {
  const [kind, id] = model.pending.split(':')
  return (kind === 'close' || kind === 'extend') && id !== undefined && id !== '' ? { kind, id } : undefined
}

const asks = (model: PortalsModel, kind: 'close' | 'extend', id: string) => model.pending === `${kind}:${id}`

/** The two tabs: the list and the form a thread's manager works in, and the trail of what happened to them. */
const tabs = [
  { value: 'portals', label: 'Portals' },
  { value: 'audit', label: 'Audit' },
] as const

const tabBarView = PortalsDef.fragment((h, model: PortalsModel) =>
  h.div
    .attr('role', 'tablist')
    .attr('aria-label', 'Portals and the audit trail')
    .class(styles.tabs)
    .children(
      ...tabs.map(tab =>
        h.button
          .key(tab.value)
          .attr('type', 'button')
          .attr('role', 'tab')
          .attr('aria-selected', String(model.tab === tab.value))
          .attr('data-portal-tab', tab.value)
          .class(styles.tab)
          .on('click', () => PortalsMessage.SelectedTab({ tab: tab.value }))
          .children(tab.label),
      ),
    ),
)

/**
 * One row of the trail. It names a participant and the carrier they came in on — the address a viewer reached the
 * owner through — and never a ticket: a gateway ticket is single-use, secret, and expires in a minute.
 */
const auditRowView = PortalsDef.fragment((h, row: PortalEvent) =>
  h.li
    .key(String(row.id))
    .attr('data-portal-event', row.kind)
    .class(styles.row)
    .children(h.p.class(styles.auditLine).children(`${row.kind} · ${row.participant ?? 'unknown'} · ${row.carrier ?? 'this machine'} · ${moment(row.at)}`)),
)

/** The trail, or why it could not be read: `portals.audit` needs the `manage` right, which a reader does not hold. */
const auditView = PortalsDef.fragment((h, model: PortalsModel) =>
  model.auditError !== ''
    ? h.p.attrs({ 'data-portal-audit-error': '' }).attr('role', 'alert').class(panelClasses.error).children(model.auditError)
    : model.trail.length === 0
      ? h.p
          .attrs({ 'data-portal-audit-empty': '' })
          .class(panelClasses.note)
          .children('No portal event on this thread yet: opening, extending, closing or reaching one writes a row here.')
      : h.ul
          .attrs({ 'data-portal-audit-list': '' })
          .class(panelClasses.list)
          .children(...model.trail.map(row => auditRowView(h, row))),
)

/** The Portals tab: this thread's rows, or the state that says there is none yet, and the form that opens one. */
const listView = PortalsDef.fragment((h, model: PortalsModel) =>
  h.div.attr('data-portal-tab-panel', 'portals').children(
    model.portals.length === 0
      ? model.error === ''
        ? h.p
            .attrs({ 'data-portals-empty': '' })
            .class(panelClasses.note)
            .children('No portal on this thread yet: open a port below, or run `mao portals open <thread> --port 5173`.')
        : []
      : h.ul
          .attrs({ 'data-portal-list': '' })
          .class(panelClasses.list)
          .children(...model.portals.map(row => rowView(h, model, row))),
    formView(h, model),
  ),
)

/** One portal: what it is, how long it has, and what the manage holders may do with it. */
const rowView = PortalsDef.fragment((h, model: PortalsModel, row: PortalRow) =>
  h.li
    .key(row.id)
    .class(styles.row)
    .attr('data-portal', row.id)
    .attr('data-status', row.status)
    .children(
      h.div.class(styles.head).children(h.span.class(styles.title).children(row.title), h.span.class(styles.facts).children(facts(row))),
      h.p.class(styles.facts).children(`${left(row, model.now)}${row.closedAt === null ? ` · until ${moment(row.expiresAt)}` : ''}`),
      row.status === 'open' ? actionsView(h, model, row) : [],
      asks(model, 'extend', row.id) ? extendConfirmView(h, model, row) : [],
    ),
)

const actionsView = PortalsDef.fragment((h, model: PortalsModel, row: PortalRow) =>
  h.div.class(styles.actions).children(
    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PortalsMessage.ClickedTicket({ id: row.id }) })
      .attr('data-portal-action', 'open')
      .class(buttonClasses.primarySm)
      .children('Open in browser'),
    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PortalsMessage.ClickedLink({ id: row.id }) })
      .attr('data-portal-action', 'link')
      .class(buttonClasses.secondarySm)
      .children('Copy link'),
    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PortalsMessage.ClickedExtend({ id: row.id }) })
      .attr('data-portal-action', 'extend')
      .class(buttonClasses.secondarySm)
      .children('Extend'),
    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PortalsMessage.ClickedClose({ id: row.id }) })
      .attr('data-portal-action', 'close')
      .class(buttonClasses.danger)
      .children('Close'),
  ),
)

/** Extending writes no data and revokes nothing; it is asked anyway because it keeps a local server reachable longer. */
const extendConfirmView = PortalsDef.fragment((h, model: PortalsModel, row: PortalRow) =>
  h.div
    .attr('data-confirm', 'extend')
    .attr('role', 'group')
    .attr('aria-label', 'Extend the portal')
    .class(styles.confirm)
    .children(
      h.p.class(panelClasses.note).children(`Extend ${row.title} to ${lifetimeOf(model.lifetime)} from now?`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: PortalsMessage.Confirmed() })
          .attr('data-action', 'confirm')
          .class(buttonClasses.primarySm)
          .children(`Extend ${lifetimeOf(model.lifetime)}`),
        // The presets are the same ask answered at once: a person pressed Extend, and these say how far.
        ...presetsOf(model.maxTtlSeconds).map(preset =>
          Button(h, {
            props: { type: 'button', disabled: model.busy || pastMaximum(model.maxTtlSeconds, preset.seconds) },
            onPress: PortalsMessage.ClickedExtendTo({ id: row.id, ttlSeconds: preset.seconds }),
          })
            .attr('data-portal-preset', String(preset.seconds))
            .class(buttonClasses.secondarySm)
            .children(preset.label),
        ),
        Button(h, { props: { type: 'button' }, onPress: PortalsMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
      // A preset past the maximum is not a refusal the panel can make for the plugin: it names the setting instead.
      ...presetsOf(model.maxTtlSeconds)
        .filter(preset => pastMaximum(model.maxTtlSeconds, preset.seconds))
        .map(preset =>
          h.p
            .key(`limit-${String(preset.seconds)}`)
            .attr('data-portal-limit', String(preset.seconds))
            .class(panelClasses.note)
            .children(
              `${preset.label} is past portals.maxTtlSeconds (${durationLabel(model.maxTtlSeconds)}): raise it with \`mao config set ${maxTtlKey} <seconds>\` to extend that far.`,
            ),
        ),
    ),
)

/** Open on a port, or on a process whose exported port the plugin resolves; the lifetime is shared with Extend. */
const formView = PortalsDef.fragment((h, model: PortalsModel) =>
  h.div
    .attr('data-portal-form', '')
    .class(styles.form)
    .children(
      h.div.class(styles.fields).children(
        h.label.class(styles.field).children(
          'Port',
          h.input
            .attr('id', 'portal-port')
            .attr('type', 'text')
            .attr('inputmode', 'numeric')
            .attr('aria-label', 'Port')
            .attr('placeholder', '5173')
            .class(styles.input)
            .value(model.port)
            .on('input', ({ value }) => PortalsMessage.TypedPort({ value })),
        ),
        h.label.class(styles.field).children(
          'Process',
          SelectField(h, {
            key: 'process',
            props: {
              id: 'portal-process',
              label: 'Process',
              value: model.process,
              wide: true,
              options: [
                { value: '', label: 'No process: use the port' },
                ...model.processes.map(entry => ({
                  value: entry.name,
                  label: `${entry.name} · ${Object.values(entry.ports)[0] === undefined ? 'no port' : String(Object.values(entry.ports)[0])}`,
                })),
              ],
            },
            onEmit: ({ value }) => PortalsMessage.SelectedProcess({ value }),
          }),
        ),
        h.label.class(styles.field).children(
          'Lifetime',
          SelectField(h, {
            key: 'lifetime',
            props: {
              id: 'portal-lifetime',
              label: 'Lifetime',
              value: model.lifetime,
              wide: true,
              options: lifetimes.map(lifetime => ({ value: String(lifetime.seconds), label: lifetime.label })),
            },
            onEmit: ({ value }) => PortalsMessage.SelectedLifetime({ value }),
          }),
        ),
        h.label.class(styles.field).children(
          'Title',
          h.input
            .attr('id', 'portal-title')
            .attr('type', 'text')
            .attr('aria-label', 'Title')
            .attr('placeholder', 'Web dev server')
            .class(styles.input)
            .value(model.title)
            .on('input', ({ value }) => PortalsMessage.TypedTitle({ value })),
        ),
      ),
      model.processesError === ''
        ? []
        : h.p.attr('data-portal-processes-error', '').class(panelClasses.note).children('Processes are off: pass a port instead.'),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || openArguments(model) === undefined }, onPress: PortalsMessage.ClickedOpen() })
          .attr('data-action', 'open')
          .class(buttonClasses.primarySm)
          .children('Open'),
      ),
    ),
)

export const PortalsNoDeps = PortalsDef.make({
  init: $ =>
    $.set({
      threadId: '',
      portals: [],
      processes: [],
      processesError: '',
      now: 0,
      tab: 'portals',
      trail: [],
      auditError: '',
      maxTtlSeconds: 0,
      port: '',
      process: '',
      title: '',
      lifetime: String(defaultLifetime),
      pending: '',
      notice: '',
      link: '',
      refusal: '',
      error: '',
      busy: false,
    }).run(LoadPortals.make(), LoadProcesses.make()),
  update: {
    Loaded: ($, { threadId, portals, now, maxTtlSeconds }) => {
      const read = { threadId, portals, now, busy: false, error: '' }
      // The 30 second tick reads the list alone and leaves the maximum the last full read found in place.
      return $.evolve(maxTtlSeconds === undefined ? read : { ...read, maxTtlSeconds })
    },
    LoadedProcesses: ($, { processes, error }) => $.evolve({ processes, processesError: error }),
    SelectedTab: ($, { tab }) => (tab === 'audit' ? $.evolve({ tab, auditError: '' }).run(LoadAudit.make()) : $.evolve({ tab })),
    LoadedAudit: ($, { events }) => $.evolve({ trail: events, auditError: '' }),
    AuditFailed: ($, { message }) => $.evolve({ auditError: message }),
    Refused: ($, { hint }) => $.evolve({ threadId: '', portals: [], now: 0, refusal: hint, busy: false, error: '' }),
    TypedPort: ($, { value }) => $.evolve({ port: value }),
    TypedTitle: ($, { value }) => $.evolve({ title: value }),
    SelectedProcess: ($, { value }) => $.evolve({ process: value }),
    SelectedLifetime: ($, { value }) => $.evolve({ lifetime: value }),
    ClickedOpen: $ => {
      const input = openArguments($.model)
      if (input === undefined) return $.evolve({})
      return $.evolve({ busy: true, notice: '', error: '', pending: '' }).run(OpenPortal.make(input))
    },
    Opened: ($, { portal }) =>
      $.evolve({
        busy: false,
        port: '',
        title: '',
        notice: `Opened 127.0.0.1:${portal.port} · ${portal.title}.`,
      }).run(LoadPortals.make()),
    ClickedExtend: ($, { id }) => $.evolve({ pending: `extend:${id}`, notice: '', error: '' }),
    ClickedExtendTo: ($, { id, ttlSeconds }) => $.evolve({ pending: '', busy: true, notice: '', error: '' }).run(ExtendPortal.make({ portal: id, ttlSeconds })),
    ClickedClose: ($, { id }) => {
      const title = $.model.portals.find(row => row.id === id)?.title ?? id
      return $.evolve({ pending: `close:${id}`, notice: '', error: '' }).run(
        AskConfirm.make({ title: `Close ${title} for every viewer?`, body: 'An open browser tab stops loading.', confirmLabel: 'Close portal', danger: true }),
      )
    },
    Cancelled: $ => $.evolve({ pending: '' }),
    Confirmed: $ => {
      const asked = confirmation($.model)
      if (asked === undefined) return $.evolve({})
      return $.evolve({ pending: '', busy: true, notice: '', error: '' }).run(
        asked.kind === 'close' ? ClosePortal.make({ id: asked.id }) : ExtendPortal.make({ portal: asked.id, ttlSeconds: Number($.model.lifetime) }),
      )
    },
    Extended: ($, { portal }) => $.evolve({ busy: false, notice: `${portal.title} now expires ${moment(portal.expiresAt)}.` }).run(LoadPortals.make()),
    Closed: ($, { portal }) => $.evolve({ busy: false, notice: `Closed ${portal.title}; every open channel ended.` }).run(LoadPortals.make()),
    ClickedTicket: ($, { id }) => $.evolve({ busy: true, notice: '', error: '' }).run(MintTicket.make({ id })),
    Ticked: ($, { url, openedTab }) =>
      $.evolve({
        busy: false,
        notice: openedTab ? `Opened in a new tab: ${url}` : `Pop-up blocked: open ${url} within 60 seconds.`,
      }),
    ClickedLink: ($, { id }) => $.evolve({ busy: true, notice: '', error: '', link: '' }).run(CopyLink.make({ id })),
    Linked: ($, { link, copied }) =>
      $.evolve({ busy: false, link, notice: copied ? 'Link copied for a teammate.' : 'The clipboard was unavailable: copy the link below.' }),
    Failed: ($, { message }) => $.evolve({ busy: false, pending: '', error: message }),
  },
  subscriptions: ({ model }) => [
    // The time left is a model value: a tick re-reads the list and the read's clock, and an expiry needs no sweeper.
    model.threadId === ''
      ? false
      : Subscription.make('portals', model.threadId, threadId =>
          Stream.tick(`${refreshMillis} millis`).pipe(
            Stream.mapEffect(() =>
              KernelClient.use(client =>
                client.invoke(portalsList, { thread: threadId }).pipe(
                  Effect.flatMap(portals => Effect.map(Clock.currentTimeMillis, now => PortalsMessage.Loaded({ threadId, portals, now }))),
                  Effect.match({
                    onSuccess: message => message,
                    onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
                  }),
                ),
              ),
            ),
          ),
        ),
  ],
  view: (h, model) => {
    const key = { 'data-portals-panel': '' }
    if (model.threadId === '' && model.error === '')
      return h.section
        .attrs(key)
        .attr('data-panel-page', '')
        .class(panelClasses.pageLane)
        .children(
          h.p
            .attrs({ 'data-portals-empty': '' })
            .class(panelClasses.note)
            .children(
              model.refusal === '' ? 'Open a thread to see its portals: one carries a local dev server to everyone who may read the thread.' : model.refusal,
            ),
        )
    return h.section
      .attrs(key)
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, { title: 'Portals', subtitle: 'Local dev servers this thread shares with everyone who may read it.' }),
        tabBarView(h, model),
        model.error === ''
          ? h.p.attrs({ 'data-portals-error': '' })
          : h.p.attrs({ 'data-portals-error': '' }).attr('role', 'alert').class(panelClasses.error).children(model.error),
        model.notice === '' ? [] : h.p.attrs({ 'data-portals-notice': '' }).attr('role', 'status').class(panelClasses.note).children(model.notice),
        model.link === '' ? [] : h.code.attrs({ 'data-portals-link': '' }).class(styles.link).children(model.link),
        model.tab === 'audit' ? auditView(h, model) : listView(h, model),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const PortalsEvents = IslandEvents

/** Portals on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Portals = PortalsNoDeps.pipe(
  Component.provide(
    [
      LoadPortals.layer,
      LoadProcesses.layer,
      LoadAudit.layer,
      OpenPortal.layer,
      ExtendPortal.layer,
      ClosePortal.layer,
      MintTicket.layer,
      CopyLink.layer,
      AskConfirm.layer.pipe(Layer.provide(PageDialog.layer)),
    ],
    { local: true },
  ),
)

export default { component: Portals, events: PortalsEvents } satisfies IslandModule
