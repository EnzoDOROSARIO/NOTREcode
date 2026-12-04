import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { Effect, Layer, Schema, Stream } from 'effect'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { IntegrationEntry, integrationsCancel, integrationsList, integrationsWatch, isCancellable } from '../contracts.ts'

/**
 * The Landing queue panel (work order NN1): until now the integration queue was a set of generated commands with no
 * surface, so a person could not see what is queued, what batch is being tested, which entry a bisection blamed, or
 * cancel one. The panel lists `integrations.list`, follows `integrations.watch` while it is drawn, groups the entries by
 * their target (`project#base`, the base one landing at a time is serialized on) and says where each one stands.
 *
 * Read-mostly: enqueue stays the agent and CLI path, and there is no Retry — a requeue has its own semantics (an entry
 * goes back in line only when its base moved, bounded by `attempts`). The one write is Cancel, which a person decides,
 * so it is a button with a confirmation and no palette shortcut.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's own connection, and the shell gives it a
 * palette row and a panel kind from `ui-metadata.ts`, loaded only when the panel first draws.
 */

/** How many entries one read asks for: `integrations.list`'s own window, without a pager nobody asked for. */
const listLimit = 200

export const QueueMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(IntegrationEntry) },
  /** One change from `integrations.watch`: a new entry, or a status move of one already listed. */
  Watched: { entry: IntegrationEntry },
  Failed: { message: Schema.String },
  ClickedCancel: { id: Schema.String },
  ClickedKeep: {},
  ConfirmedCancel: { id: Schema.String },
  Cancelled: { entry: IntegrationEntry },
  Refreshed: {},
})

/** `integrations.list`: every entry in queue order (enqueued first), queued and settled alike. */
export class LoadQueue extends Command.Service<LoadQueue>()('queue-island/LoadQueue', {
  args: {},
  success: QueueMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(integrationsList, { limit: listLimit }).pipe(
          Effect.match({
            onSuccess: entries => QueueMessage.Loaded({ entries }),
            onFailure: error => QueueMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `integrations.cancel`: the person confirmed, so this is the one call the panel makes. */
/** Cancel is a person's decision, asked in the page dialog: a yes is `ConfirmedCancel`, a no keeps the entry. */
export class AskCancel extends Command.Service<AskCancel>()('queue-island/AskCancel', {
  args: { id: Schema.String },
  success: QueueMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ id }: { readonly id: string }) =>
        askPerson<typeof QueueMessage.Type>(dialogs, {
          plugin: 'integration-queue',
          title: 'Cancel this entry?',
          body: 'Nothing it holds is landed, and the thread stays as it is; queue it again to land it later.',
          confirmLabel: 'Cancel the entry',
          tone: 'danger',
          yes: QueueMessage.ConfirmedCancel({ id }),
          no: QueueMessage.ClickedKeep(),
          busy: message => QueueMessage.Failed({ message }),
        })
    }),
  )
}

export class CancelIntegration extends Command.Service<CancelIntegration>()('queue-island/CancelIntegration', {
  args: { id: Schema.String },
  success: QueueMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(integrationsCancel, { id }).pipe(
          Effect.match({
            onSuccess: entry => QueueMessage.Cancelled({ entry }),
            onFailure: error => QueueMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  target: css.class({ margin: 0, fontWeight: 'medium', fontSize: 'sm', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'sm', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  state: css.class({ fontSize: 'sm', fontWeight: 'medium' }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  reason: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  confirm: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const QueueModel = Schema.Struct({
  entries: Schema.Array(IntegrationEntry),
  /** The entry whose Cancel was clicked and is waiting on its second press; `''` when none is armed. */
  confirming: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
  /** Whether `integrations.list` has answered at least once: until it does, the panel knows nothing about the queue. */
  loaded: Schema.Boolean,
})

type QueueModel = typeof QueueModel.Type
type QueueEntry = typeof IntegrationEntry.Type

/** Whether the entry parked instead of landing: its note is then a failure, drawn as one. */
const parked = (entry: QueueEntry): boolean => entry.status === 'conflicted' || entry.status === 'refused' || entry.status === 'failed'

/**
 * One entry's state, in the words a person reads. The status is the contract's (`queued`, `running`, `landed` …), and
 * the two derived phrases come from the entry itself: a running entry says how big the batch it is gated with, and a
 * parked one names the gate that failed, or says the bisection blamed it.
 */
const stateOf = (entry: QueueEntry, batch: number): string => {
  if (entry.status === 'running') return `testing in batch of ${batch}`
  if (entry.status === 'queued') return 'queued'
  if (entry.status === 'landed') return 'landed'
  if (entry.status === 'skipped') return 'skipped'
  if (entry.status === 'cancelled') return 'cancelled'
  if (entry.status === 'conflicted') return 'parked: the rebase conflicted'
  const gate =
    entry.failedChecks.length > 0 ? `${entry.failedChecks.join(', ')} failed` : entry.status === 'refused' ? 'the gate refused' : 'the landing failed'
  return `parked: ${gate}${bisected(entry) ? ' · blamed by bisection' : ''}`
}

/** A batch of one is `alone`, so the phrase only appears when a bisection really named this entry out of a stack. */
const bisected = (entry: QueueEntry): boolean => {
  const blamed = /failed in a batch of (\d+)/u.exec(entry.note ?? '')
  return blamed !== null && Number(blamed[1]) > 1
}

/** The entries of one target, in queue order: the batch a running one is tested with is exactly this group. */
const batchOf = (entries: ReadonlyArray<QueueEntry>, target: string): number =>
  entries.filter(entry => entry.target === target && entry.status === 'running').length

/** `2026-11-29 09:04` in UTC: the same moment in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/**
 * How long an entry has waited, in the unit a person reads it in; past a day the day itself is the useful answer, and a
 * date is one every reader reads the same way.
 */
const age = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours} h ago` : moment(at)
}

/** What the row says under its thread: when it was queued, how many attempts it used, and the run working it. */
const facts = (entry: QueueEntry, now: number): string => {
  const parts: Array<string> = [`queued ${age(entry.enqueuedAt, now)}`, moment(entry.enqueuedAt)]
  if (entry.attempts > 0) parts.push(`attempt ${entry.attempts}`)
  if (entry.runId !== null) parts.push(`run ${entry.runId.slice(0, 8)}`)
  return parts.join(' · ')
}

/** The entries grouped by target, in queue order: the first group is the target whose oldest entry came first. */
const groups = (entries: ReadonlyArray<QueueEntry>): ReadonlyArray<{ readonly target: string; readonly entries: ReadonlyArray<QueueEntry> }> => {
  const byTarget = new Map<string, Array<QueueEntry>>()
  for (const entry of entries) {
    const group = byTarget.get(entry.target) ?? []
    group.push(entry)
    byTarget.set(entry.target, group)
  }
  return [...byTarget.entries()].map(([target, group]) => ({ target, entries: group }))
}

const QueueDef = Html.component({ name: 'Queue', model: QueueModel, message: QueueMessage, events: IslandEvents })

/** One entry: its thread and state, when it was queued, why it parked, and the one write it allows. */
const rowView = QueueDef.fragment((h, model: QueueModel, entry: QueueEntry, batch: number, now: number) =>
  h.li
    .attr('data-queue-entry', entry.id)
    .attr('data-queue-state', entry.status)
    .class(styles.row)
    .children(
      h.div.class(styles.head).children(
        h.span
          .attr('data-queue-thread', entry.thread)
          .class(styles.title)
          .children(`thread ${entry.thread.slice(0, 8)}`),
        h.span.attr('data-queue-status', entry.status).class(styles.state).children(stateOf(entry, batch)),
      ),
      h.p.class(styles.facts).children(facts(entry, now)),
      // A parked entry's note is the failure a person acts on; a landed one's is a flake or a skip, read as a note.
      entry.note === null
        ? []
        : h.p
            .attr('data-queue-reason', String(parked(entry)))
            .class(parked(entry) ? styles.reason : panelClasses.note)
            .children(entry.note),
      isCancellable(entry.status)
        ? h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: QueueMessage.ClickedCancel({ id: entry.id }) })
              .attr('data-queue-action', 'cancel')
              .class(buttonClasses.secondarySm)
              .children('Cancel'),
          )
        : [],
    ),
)

/** One target: its heading and the entries waiting on it, the base one landing at a time is serialized on. */
const groupView = QueueDef.fragment((h, model: QueueModel, target: string, entries: ReadonlyArray<QueueEntry>, now: number) =>
  h.section
    .attr('data-queue-target', target)
    .class(styles.group)
    .children(
      h.p.class(styles.target).children(`${target} · ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`),
      h.ul
        .class(panelClasses.list)
        .attr('data-queue-list', target)
        .children(...entries.map(entry => rowView(h, model, entry, batchOf(model.entries, target), now))),
    ),
)

export const QueueNoDeps = QueueDef.make({
  init: $ => $.set({ entries: [], confirming: '', notice: '', error: '', busy: true, loaded: false }).run(LoadQueue.make()),
  update: {
    Loaded: ($, { entries }) => $.evolve({ entries: [...entries], busy: false, error: '', loaded: true }),
    // The watch re-sends an entry on every change: the row moves in place instead of a reload losing the scroll.
    Watched: ($, { entry }) => {
      const known = $.model.entries.some(row => row.id === entry.id)
      return known ? $.evolve({ entries: $.model.entries.map(row => (row.id === entry.id ? entry : row)) }) : $.evolve({ entries: [...$.model.entries, entry] })
    },
    Failed: ($, { message }) => $.evolve({ busy: false, confirming: '', error: message }),
    // Asking first: the click arms the confirmation and sends nothing.
    ClickedCancel: ($, { id }) => $.evolve({ confirming: id, notice: '', error: '' }).run(AskCancel.make({ id })),
    ClickedKeep: $ => $.evolve({ confirming: '', notice: 'Kept: the entry is still in the queue.' }),
    ConfirmedCancel: ($, { id }) => $.evolve({ busy: true, confirming: '', notice: '', error: '' }).run(CancelIntegration.make({ id })),
    Cancelled: ($, { entry }) =>
      $.evolve({
        busy: false,
        notice: `Cancelled: ${entry.thread.slice(0, 8)} settles cancelled and nothing was landed. Queue it again to land it later.`,
        entries: $.model.entries.map(row => (row.id === entry.id ? entry : row)),
      }),
    Refreshed: $ => $.evolve({ busy: true, notice: '', error: '' }).run(LoadQueue.make()),
  },
  subscriptions: () => [
    // The panel follows the queue while it is drawn: an entry a colleague queues, and every status move, land here.
    Subscription.make(
      'queue-watch',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(integrationsWatch, {})))).pipe(
        Stream.map(entry => QueueMessage.Watched({ entry })),
        Stream.catchCause(() => Stream.make(QueueMessage.Failed({ message: 'integrations.watch stopped: refresh the panel to follow the queue again.' }))),
      ),
    ),
  ],
  view: (h, model) => {
    const now = Date.now()
    const grouped = groups(model.entries)
    return h.section
      .attr('id', 'queue-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Landing queue',
          count: model.loaded && model.error === '' ? model.entries.length : undefined,
          subtitle: 'Thread workspaces waiting to land, grouped by the branch they land on.',
          actions: [
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: QueueMessage.Refreshed() })
              .attr('data-queue-refresh', '')
              .class(buttonClasses.secondarySm)
              .children('Refresh'),
          ],
        }),
        model.error === '' ? h.p.attr('id', 'queue-error') : PanelParts.error(h, { message: model.error, id: 'queue-error' }),
        model.notice === ''
          ? []
          : h.p.attr('id', 'queue-notice').attr('data-queue-notice', '').attr('role', 'status').class(panelClasses.notice).children(model.notice),
        model.entries.length === 0
          ? model.error !== ''
            ? // A failed read knows nothing about the queue: the alert says why, and no slot claims there is none.
              []
            : // Before the first answer, the panel says it is reading; only a read that came back empty says "Nothing queued".
              model.loaded
              ? h.div
                  .attr('id', 'queue-empty')
                  .attr('data-queue-empty', '')
                  .children(
                    PanelParts.empty(h, {
                      icon: panelIcons.branch,
                      title: 'Nothing queued',
                      text: 'The command palette’s “Integrations: Enqueue” adds a thread once its workspace is snapshotted (“Workspaces: Snapshot”); from a terminal, mao integrations enqueue does the same.',
                    }),
                  )
              : h.p.attr('id', 'queue-reading').attr('role', 'status').class(panelClasses.note).children('Reading the landing queue…')
          : h.div
              .attr('id', 'queue-groups')
              .class(styles.group)
              .children(...grouped.map(group => groupView(h, model, group.target, group.entries, now))),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const QueueEvents = IslandEvents

/** The Landing queue on Effect UI: its read, its watch and its one write all run through the page's connection. */
export const Queue = QueueNoDeps.pipe(Component.provide([LoadQueue.layer, CancelIntegration.layer, AskCancel.layer.pipe(Layer.provide(PageDialog.layer))]))

export default { component: Queue, events: QueueEvents } satisfies IslandModule
