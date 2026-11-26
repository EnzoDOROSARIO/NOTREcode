import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Portal, PortalListed, portalsClose, portalsExtend, portalsLink, portalsList, portalsOpen, portalsTicket } from '@maocode/portals/contracts'
import { Process, processesList } from '@maocode/processes/contracts'
import { Clock, Effect, Schema, Stream } from 'effect'
import { copyText } from '../../clipboard.ts'
import { inlineError, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents, IslandParams } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * The Portals panel (`plans/portals.md` §2.9): one thread's local ports, each reachable by everyone who may read the
 * thread until it expires. Open one on a port or on a process this installation runs (`processes.list`), extend it,
 * close it behind a confirmation, open it in a browser tab through `portals.ticket`, or copy the `mao-portal:` link a
 * teammate attaches. An Effect UI island (`effect-ui/island.ts`) whose `threadId` is a panel param (`IslandParams`):
 * two panels of two threads read their own portals. A subscription re-reads `portals.list` while the panel is open, so
 * the time each portal has left stays true and an expiry shows up without a reload.
 */

/** How often the panel re-reads its list: the time left is rounded to minutes, so half a minute is close enough. */
const refreshMillis = 30_000

/** The lifetimes the form and the extend action offer, in seconds: one hour, the default, and a day. */
const lifetimes = [
  { seconds: 3_600, label: '1 h' },
  { seconds: 28_800, label: '8 h' },
  { seconds: 86_400, label: '24 h' },
] as const

const defaultLifetime = 28_800

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65_535 }))

export const PortalsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, portals: Schema.Array(PortalListed), now: Schema.Number },
  /** The processes the form can open on: an empty list with an `error` keeps the port field usable. */
  LoadedProcesses: { processes: Schema.Array(Process), error: Schema.String },
  TypedPort: { value: Schema.String },
  TypedTitle: { value: Schema.String },
  SelectedProcess: { value: Schema.String },
  SelectedLifetime: { value: Schema.String },
  ClickedOpen: {},
  Opened: { portal: Portal },
  ClickedExtend: { id: Schema.String },
  ClickedClose: { id: Schema.String },
  Cancelled: {},
  Confirmed: {},
  Extended: { portal: Portal },
  Closed: { portal: Portal },
  ClickedTicket: { id: Schema.String },
  Ticked: { id: Schema.String, url: Schema.String, openedTab: Schema.Boolean },
  ClickedLink: { id: Schema.String },
  Linked: { id: Schema.String, link: Schema.String, copied: Schema.Boolean },
  Failed: { message: Schema.String },
})

/** `portals.list` for the panel's own thread, with the read's clock so the time left is a model value, not a render. */
export class LoadPortals extends Command.Service<LoadPortals>()('portals-island/LoadPortals', {
  args: {},
  success: PortalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params['threadId'] ?? ''
      return () =>
        threadId === ''
          ? Effect.succeed(PortalsMessage.Loaded({ threadId: '', portals: [], now: 0 }))
          : client.invoke(portalsList, { thread: threadId }).pipe(
              Effect.flatMap(portals => Effect.map(Clock.currentTimeMillis, now => PortalsMessage.Loaded({ threadId, portals, now }))),
              Effect.match({
                onSuccess: message => message,
                onFailure: error => PortalsMessage.Failed({ message: describeError(error) }),
              }),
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
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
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
  port: Schema.String,
  process: Schema.String,
  title: Schema.String,
  lifetime: Schema.String,
  /** `close:<id>` or `extend:<id>` while that row waits for its confirmation; empty when none does. */
  pending: Schema.String,
  notice: Schema.String,
  /** The link the last Copy link read, kept in the panel so it can be copied by hand. */
  link: Schema.String,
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
      asks(model, 'close', row.id) ? closeConfirmView(h, row) : [],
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
      h.p.class(settingsNote).children(`Extend ${row.title} to ${lifetimeOf(model.lifetime)} from now?`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: PortalsMessage.Confirmed() })
          .attr('data-action', 'confirm')
          .class(buttonClasses.primarySm)
          .children(`Extend ${lifetimeOf(model.lifetime)}`),
        Button(h, { props: { type: 'button' }, onPress: PortalsMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    ),
)

/** Closing ends every viewer's channel at once, so the row asks what goes away before it goes. */
const closeConfirmView = PortalsDef.fragment((h, row: PortalRow) =>
  h.div
    .attr('data-confirm', 'close')
    .attr('role', 'alertdialog')
    .attr('aria-label', 'Close the portal')
    .class(styles.confirm)
    .children(
      h.p.class(settingsNote).children(`Close ${row.title} for every viewer? An open browser tab stops loading.`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: PortalsMessage.Confirmed() })
          .attr('data-action', 'confirm')
          .class(buttonClasses.danger)
          .children('Close portal'),
        Button(h, { props: { type: 'button' }, onPress: PortalsMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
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
          h.select
            .attr('id', 'portal-process')
            .attr('aria-label', 'Process')
            .class(styles.input)
            .value(model.process)
            .on('change', ({ value }) => PortalsMessage.SelectedProcess({ value }))
            .children(
              h.option.attr('value', '').children('No process: use the port'),
              ...model.processes.map(entry =>
                h.option
                  .attr('value', entry.name)
                  .children(`${entry.name} · ${Object.values(entry.ports)[0] === undefined ? 'no port' : String(Object.values(entry.ports)[0])}`),
              ),
            ),
        ),
        h.label.class(styles.field).children(
          'Lifetime',
          h.select
            .attr('id', 'portal-lifetime')
            .attr('aria-label', 'Lifetime')
            .class(styles.input)
            .value(model.lifetime)
            .on('change', ({ value }) => PortalsMessage.SelectedLifetime({ value }))
            .children(...lifetimes.map(lifetime => h.option.attr('value', String(lifetime.seconds)).children(lifetime.label))),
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
      model.processesError === '' ? [] : h.p.attr('data-portal-processes-error', '').class(settingsNote).children('Processes are off: pass a port instead.'),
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
      port: '',
      process: '',
      title: '',
      lifetime: String(defaultLifetime),
      pending: '',
      notice: '',
      link: '',
      error: '',
      busy: false,
    }).run(LoadPortals.make(), LoadProcesses.make()),
  update: {
    Loaded: ($, { threadId, portals, now }) => $.evolve({ threadId, portals, now, busy: false, error: '' }),
    LoadedProcesses: ($, { processes, error }) => $.evolve({ processes, processesError: error }),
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
    ClickedClose: ($, { id }) => $.evolve({ pending: `close:${id}`, notice: '', error: '' }),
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
        .class(settingsPanel)
        .children(
          h.p
            .attrs({ 'data-portals-empty': '' })
            .class(settingsNote)
            .children('Open a thread to see its portals: one carries a local dev server to everyone who may read the thread.'),
        )
    return h.section
      .attrs(key)
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === ''
          ? h.p.attrs({ 'data-portals-error': '' })
          : h.p.attrs({ 'data-portals-error': '' }).attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attrs({ 'data-portals-notice': '' }).attr('role', 'status').class(settingsNote).children(model.notice),
        model.link === '' ? [] : h.code.attrs({ 'data-portals-link': '' }).class(styles.link).children(model.link),
        model.portals.length === 0
          ? model.error === ''
            ? h.p
                .attrs({ 'data-portals-empty': '' })
                .class(settingsNote)
                .children('No portal on this thread yet: open a port below, or run `mao portals open <thread> --port 5173`.')
            : []
          : h.ul
              .attrs({ 'data-portal-list': '' })
              .class(styles.list)
              .children(...model.portals.map(row => rowView(h, model, row))),
        formView(h, model),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const PortalsEvents = IslandEvents

/** Portals on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Portals = PortalsNoDeps.pipe(
  Component.provide([LoadPortals.layer, LoadProcesses.layer, OpenPortal.layer, ExtendPortal.layer, ClosePortal.layer, MintTicket.layer, CopyLink.layer]),
)
