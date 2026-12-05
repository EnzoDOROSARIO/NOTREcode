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
import { TextKit } from '@maocode/runtime-contracts/text'
import { threadsGet } from '@maocode/threads/contracts'

/**
 * The Landing queue panel (work order NN1): until now the integration queue was a set of generated commands with no
 * surface, so a person could not see what is queued, what batch is being tested, which entry a bisection blamed, or
 * cancel one. The panel lists `integrations.list`, follows `integrations.watch` while it is drawn, groups the entries by
 * their target (`project#base`, the base one landing at a time is serialized on) and says where each one stands.
 *
 * Owner round 29 (r29-img7) rebuilt it after GitHub's merge queue, Mergify's queue dashboard and Graphite: sections a
 * person reads top down (Landing now with its rebase → checks → land steps and their times, Waiting with a position and
 * what each entry waits on, Needs attention with why, Done folded behind its count), each entry named by its thread's
 * title and its target as a short `project › branch` chip.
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

/** Thread id → title, for the threads the caller may read; a thread missing here keeps its short id. */
const Titles = Schema.Record(Schema.String, Schema.String)

export const QueueMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(IntegrationEntry), titles: Titles },
  TitlesSeen: { titles: Titles },
  ToggledDone: {},
  /** One change from `integrations.watch`: a new entry, or a status move of one already listed. */
  Watched: { entry: IntegrationEntry },
  Failed: { message: Schema.String },
  ClickedCancel: { id: Schema.String },
  ClickedKeep: {},
  ConfirmedCancel: { id: Schema.String },
  Cancelled: { entry: IntegrationEntry },
  Refreshed: {},
})

/** One `threads.get` per thread, four at a time: a thread the caller may not read, or no threads plugin, keeps its id. */
const titlesOf = (client: typeof KernelClient.Service, threads: ReadonlyArray<string>) =>
  Effect.forEach(
    [...new Set(threads)],
    thread =>
      client.invoke(threadsGet, { thread }).pipe(
        Effect.map(found => (found.title === '' ? [] : [[thread, found.title] as const])),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map(pairs => Object.fromEntries(pairs.flat())))

/** `integrations.list`: every entry in queue order (enqueued first), queued and settled alike, with its thread's title. */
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
          Effect.flatMap(entries =>
            Effect.map(
              titlesOf(
                client,
                entries.map(entry => entry.thread),
              ),
              titles => QueueMessage.Loaded({ entries, titles }),
            ),
          ),
          Effect.catch(error => Effect.succeed(QueueMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** The title of a thread an entry the watch sent names, when the panel did not know it yet. */
export class LoadTitle extends Command.Service<LoadTitle>()('queue-island/LoadTitle', {
  args: { thread: Schema.String },
  success: QueueMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) => Effect.map(titlesOf(client, [thread]), titles => QueueMessage.TitlesSeen({ titles }))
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
  sections: css.class({ display: 'flex', flexDirection: 'column', gap: 3 }),
  sectionTitle: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg-muted' }),
  head: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0, flexWrap: 'wrap' }),
  position: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'xs', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums', minWidth: '20px' }),
  title: css.class({ flex: '1 1 auto', minWidth: 0, fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  state: css.class({ flex: 'none', fontSize: 'sm', color: 'fg-muted' }),
  stateDanger: css.class({ flex: 'none', fontSize: 'sm', color: 'danger-ink' }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  // The status phrase carries the red; the note under it is the recovery a person reads, so it stays quiet.
  reason: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  // Graphite's step strip: one line, done steps with their time, the current one marked, the rest quiet.
  steps: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm' }),
  step: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    color: 'fg-subtle',
    fontVariantNumeric: 'tabular-nums',
    '&[data-step-state="done"]': { color: 'fg-muted' },
    '&[data-step-state="current"]': { color: 'accent-ink', fontWeight: 'medium' },
  }),
  stepDot: css.class({
    width: '6px',
    height: '6px',
    borderRadius: 'full',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'currentColor',
    '[data-step-state="done"] > &, [data-step-state="current"] > &': { backgroundColor: 'currentColor' },
  }),
  stepArrow: css.class({ color: 'fg-subtle' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  doneToggle: css.class({
    alignSelf: 'flex-start',
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    fontWeight: 'medium',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minHeight: '44px' },
    '&::before': { content: '"▸ "' },
    '&[aria-expanded="true"]::before': { content: '"▾ "' },
  }),
}

const QueueModel = Schema.Struct({
  entries: Schema.Array(IntegrationEntry),
  titles: Titles,
  /** Whether this instance unfolded its Done section. */
  showDone: Schema.Boolean,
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
  if (entry.status === 'running') return batch > 1 ? `testing in batch of ${batch}` : 'landing'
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

/** The entries of one target being gated together: the batch a running one is tested with. */
const batchOf = (entries: ReadonlyArray<QueueEntry>, target: string): number =>
  entries.filter(entry => entry.target === target && entry.status === 'running').length

/** `6d23cd3a-…` → `thread 6d23cd3a` when the panel knows no title: the short id the CLI prints. */
const titleOf = (titles: Readonly<Record<string, string>>, entry: QueueEntry): string =>
  titles[entry.thread] ?? entry.description ?? `thread ${entry.thread.slice(0, 8)}`

/** `/home/me/fleet/mao-live-proj` + `main` → `mao-live-proj › main`: the full target stays in the chip's tip. */
const targetLabel = (entry: QueueEntry): string => `${entry.project.split('/').findLast(part => part !== '') ?? entry.project} › ${entry.base}`

/** `12s`, `4m 05s`, `1h 02m`: how long a step took. */
const duration = (millis: number): string => {
  const seconds = Math.round(millis / 1000)
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(seconds / 3_600)}h ${String(Math.floor((seconds % 3_600) / 60)).padStart(2, '0')}m`
}

/** The three steps of one landing (Graphite's strip), each done with its time, current, or still ahead. */
const stepsOf = (entry: QueueEntry) => {
  const phases = entry.phases ?? {}
  const gateTimes = Object.values(phases.gates ?? {})
  const measured = [
    { id: 'rebase', label: 'Rebase', time: phases.rebase },
    { id: 'gates', label: 'Checks', time: gateTimes.length === 0 || phases.push === undefined ? undefined : gateTimes.reduce((sum, time) => sum + time, 0) },
    { id: 'push', label: 'Land', time: phases.push },
  ]
  const current = measured.findIndex(step => step.time === undefined)
  return measured.map((step, index) => ({
    ...step,
    state: step.time !== undefined ? 'done' : index === current ? 'current' : 'pending',
  }))
}

/** Mergify's "waits on": the entry ahead of this one in its target's line, or the landing it waits behind. */
const waitsOn = (model: QueueModel, entry: QueueEntry): string => {
  const line = model.entries.filter(other => other.target === entry.target && (other.status === 'running' || other.status === 'queued'))
  const ahead = line[line.findIndex(other => other.id === entry.id) - 1]
  return ahead === undefined ? 'next' : `behind ${titleOf(model.titles, ahead)}`
}

const positionOf = (model: QueueModel, entry: QueueEntry): number =>
  model.entries.filter(other => other.target === entry.target && other.status === 'queued').findIndex(other => other.id === entry.id) + 1

/** What a settled row says: when it settled, how long the whole landing took, and the attempts it used. */
const settledFacts = (entry: QueueEntry, now: number): string =>
  [
    entry.settledAt === null
      ? `queued ${TextKit.age({ now, at: entry.enqueuedAt, style: 'detail' })}`
      : `${entry.status} ${TextKit.age({ now, at: entry.settledAt, style: 'detail' })}`,
    entry.settledAt === null ? '' : `took ${duration(entry.settledAt - entry.enqueuedAt)}`,
    entry.attempts > 1 ? `attempt ${entry.attempts}` : '',
  ]
    .filter(Boolean)
    .join(' · ')

const sectionOf = (entry: QueueEntry): 'running' | 'waiting' | 'attention' | 'done' => {
  if (entry.status === 'running') return 'running'
  if (entry.status === 'queued') return 'waiting'
  return parked(entry) ? 'attention' : 'done'
}

const QueueDef = Html.component({ name: 'Queue', model: QueueModel, message: QueueMessage, events: IslandEvents })

/** One entry: its title and target, where it stands for its section, why it parked, and the one write it allows. */
const rowView = QueueDef.fragment((h, model: QueueModel, entry: QueueEntry, now: number) => {
  const section = sectionOf(entry)
  const danger = section === 'attention'
  return h.li
    .attr('data-queue-entry', entry.id)
    .attr('data-queue-state', entry.status)
    .class(panelClasses.row, panelClasses.rowStack)
    .children(
      h.div.class(styles.head).children(
        section === 'waiting'
          ? h.span
              .attr('data-queue-position', '')
              .class(styles.position)
              .children(`#${positionOf(model, entry)}`)
          : [],
        h.span.attr('data-queue-title', '').attr('data-queue-thread', entry.thread).class(styles.title).children(titleOf(model.titles, entry)),
        h.span.attr('data-queue-target-chip', '').attr('data-tip', entry.target).class(panelClasses.chip).children(targetLabel(entry)),
        h.span
          .attr('data-queue-status', entry.status)
          .class(danger ? styles.stateDanger : styles.state)
          .children(stateOf(entry, batchOf(model.entries, entry.target))),
      ),
      section === 'running'
        ? h.ol
            .attr('aria-label', 'Steps')
            .class(styles.steps)
            .children(
              ...stepsOf(entry).flatMap((step, index) => [
                index === 0 ? [] : h.li.attr('aria-hidden', 'true').class(styles.stepArrow).children('→'),
                h.li
                  .attr('data-queue-step', step.id)
                  .attr('data-step-state', step.state)
                  .class(styles.step)
                  .children(
                    h.span.attr('aria-hidden', 'true').class(styles.stepDot),
                    step.time === undefined ? step.label : `${step.label} ${duration(step.time)}`,
                  ),
              ]),
            )
        : [],
      section === 'waiting'
        ? h.p
            .class(styles.facts)
            .children(
              h.span.attr('data-queue-waits', '').children(waitsOn(model, entry)),
              ` · queued ${TextKit.age({ now, at: entry.enqueuedAt, style: 'detail' })}`,
            )
        : h.p
            .class(styles.facts)
            .children(
              section === 'running'
                ? `started ${TextKit.age({ now, at: entry.startedAt ?? entry.enqueuedAt, style: 'detail' })}${entry.attempts > 1 ? ` · attempt ${entry.attempts}` : ''}`
                : settledFacts(entry, now),
            ),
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
    )
})

const sectionTitles = { running: 'Landing now', waiting: 'Waiting', attention: 'Needs attention', done: 'Done' } as const

/** One section: its title with a count, then its rows; Done is folded behind a disclosure until this instance opens it. */
const sectionView = QueueDef.fragment((h, model: QueueModel, name: keyof typeof sectionTitles, entries: ReadonlyArray<QueueEntry>, now: number) =>
  h.section
    .attr('data-queue-section', name)
    .attr('aria-label', sectionTitles[name])
    .class(panelClasses.section)
    .children(
      name === 'done'
        ? h.button
            .attr('type', 'button')
            .attr('data-queue-done-toggle', '')
            .attr('aria-expanded', String(model.showDone))
            .on('click', QueueMessage.ToggledDone())
            .class(styles.doneToggle)
            .children(`${sectionTitles[name]} · ${entries.length}`)
        : h.h2.class(styles.sectionTitle).children(`${sectionTitles[name]} · ${entries.length}`),
      name === 'done' && !model.showDone ? [] : h.ul.class(panelClasses.list).children(...entries.map(entry => rowView(h, model, entry, now))),
    ),
)

export const QueueNoDeps = QueueDef.make({
  init: $ => $.set({ entries: [], titles: {}, showDone: false, confirming: '', notice: '', error: '', busy: true, loaded: false }).run(LoadQueue.make()),
  update: {
    Loaded: ($, { entries, titles }) => $.evolve({ entries: [...entries], titles, busy: false, error: '', loaded: true }),
    TitlesSeen: ($, { titles }) => $.evolve({ titles: { ...$.model.titles, ...titles } }),
    ToggledDone: $ => $.evolve({ showDone: !$.model.showDone }),
    // The watch re-sends an entry on every change: the row moves in place instead of a reload losing the scroll.
    Watched: ($, { entry }) => {
      const known = $.model.entries.some(row => row.id === entry.id)
      if (known) return $.evolve({ entries: $.model.entries.map(row => (row.id === entry.id ? entry : row)) })
      const next = $.evolve({ entries: [...$.model.entries, entry] })
      return entry.thread in $.model.titles ? next : next.run(LoadTitle.make({ thread: entry.thread }))
    },
    Failed: ($, { message }) => $.evolve({ busy: false, confirming: '', error: message }),
    // Asking first: the click arms the confirmation and sends nothing.
    ClickedCancel: ($, { id }) => $.evolve({ confirming: id, notice: '', error: '' }).run(AskCancel.make({ id })),
    ClickedKeep: $ => $.evolve({ confirming: '', notice: 'Kept: the entry is still in the queue.' }),
    ConfirmedCancel: ($, { id }) => $.evolve({ busy: true, confirming: '', notice: '', error: '' }).run(CancelIntegration.make({ id })),
    Cancelled: ($, { entry }) =>
      $.evolve({
        busy: false,
        notice: `Cancelled: ${titleOf($.model.titles, entry)} settles cancelled and nothing was landed. Queue it again to land it later.`,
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
    const bySection = (name: ReturnType<typeof sectionOf>) => model.entries.filter(entry => sectionOf(entry) === name)
    const done = bySection('done').toSorted((left, right) => (right.settledAt ?? 0) - (left.settledAt ?? 0))
    return h.section
      .attr('id', 'queue-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Landing queue',
          count: model.loaded && model.error === '' ? model.entries.length : undefined,
          subtitle: 'Thread workspaces landing one at a time on their branch.',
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
              .class(styles.sections)
              .children(
                ...(['running', 'waiting', 'attention'] as const).flatMap(name => {
                  const entries = bySection(name)
                  return entries.length === 0 ? [] : [sectionView(h, model, name, entries, now)]
                }),
                done.length === 0 ? [] : sectionView(h, model, 'done', done, now),
              ),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const QueueEvents = IslandEvents

/** The Landing queue on Effect UI: its read, its watch and its one write all run through the page's connection. */
export const Queue = QueueNoDeps.pipe(
  Component.provide([LoadQueue.layer, LoadTitle.layer, CancelIntegration.layer, AskCancel.layer.pipe(Layer.provide(PageDialog.layer))]),
)

export default { component: Queue, events: QueueEvents } satisfies IslandModule
