import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { Context, Effect, Schema } from 'effect'
import { LandingQueueEntry, landingQueue } from '../contracts.ts'

/**
 * The Fleet landing queue panel: the lead's `land-queue.txt` and its `ledger.tsv` as one screen, so the queue the shell
 * consumer drains is visible where the rest of the work lives. It replicates the landing queue screens a fleet owner
 * already knows (GitHub's merge queue, Buildkite's queue, the integration queue beside it): the batch being gated sits
 * on top with its lane and lander, the waiters follow in pop order, and a refusal keeps its reason folded behind "Why"
 * so a failed attempt never buries the queue. Nothing here decides or lands anything: the consumer owns that.
 */

export const LandingFleetMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(LandingQueueEntry) },
  Failed: { message: Schema.String },
  Toggled: { bookmark: Schema.String },
  Refresh: {},
})

const styles = {
  bookmark: css.class({ fontFamily: 'mono', fontSize: 'md', fontWeight: 'medium', color: 'fg', overflowWrap: 'anywhere' }),
  lane: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  status: css.class({ flex: 'none', fontSize: 'xs', color: 'fg-muted' }),
  refused: css.class({ color: 'danger-ink' }),
  why: css.class({ alignSelf: 'flex-start', minHeight: '32px', phone: { minHeight: '44px' } }),
  reason: css.class({ margin: 0, paddingBlock: 1, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  icon: css.class({ flex: 'none', marginInlineEnd: '4px' }),
}

/** The word a person reads for a ledger state: the queue's own vocabulary, not the file's. */
const statusWord = (entry: LandingQueueEntry): string => {
  switch (entry.status) {
    case 'running':
      return 'Landing'
    case 'pushed':
      return 'Landed'
    case 'refused':
      return 'Refused'
    case 'host-failed':
      return 'Host failed'
    case 'cancelled':
      return 'Cancelled'
    default:
      return `Queued · #${entry.position}`
  }
}

const glyphOf = (entry: LandingQueueEntry): string => {
  switch (entry.status) {
    case 'running':
      return panelIcons.bolt
    case 'pushed':
      return panelIcons.check
    case 'refused':
    case 'host-failed':
      return panelIcons.clock
    default:
      return panelIcons.branch
  }
}

/**
 * The refusal reason a row folds behind Why. Only a failed attempt has one: a queued line's last event is who queued it
 * and a running one's is its batch, neither of which a person needs behind a button.
 */
const reasonOf = (entry: LandingQueueEntry): string => {
  if (entry.status !== 'refused' && entry.status !== 'host-failed') return ''
  if (entry.detail !== null && entry.detail !== '') return entry.detail
  return 'The lander refused the batch and the ledger carries no reason.'
}

const rowView = (h: Html.H<typeof LandingFleetMessage.Type>, entry: LandingQueueEntry, expanded: boolean) => {
  const reason = reasonOf(entry)
  return h.li
    .class(panelClasses.row, panelClasses.rowStack)
    .attr('data-fleet-row', entry.bookmark)
    .attr('data-fleet-state', entry.status)
    .children(
      h.div.class(panelClasses.rowHead).children(
        h.span.class(styles.bookmark).children(h.span.class(styles.icon, glyphOf(entry)).attr('aria-hidden', 'true'), entry.bookmark),
        h.div.class(panelClasses.rowAside).children(
          entry.status === 'running' && entry.lane !== null
            ? h.span
                .class(styles.lane)
                .attr('data-fleet-lane', '')
                .children(`lane ${String(entry.lane)}${entry.lander === null ? '' : ` · ${entry.lander}`}`)
            : null,
          h.span
            .class(styles.status, entry.status === 'refused' ? styles.refused : false)
            .attr('data-fleet-status', '')
            .children(statusWord(entry)),
        ),
      ),
      h.p.class(panelClasses.rowMeta).children(h.span.class(panelClasses.mono).children(entry.id), entry.since === null ? null : ` · ${entry.since}`),
      reason === ''
        ? null
        : h.div.children(
            expanded ? h.p.attr('data-fleet-reason', entry.bookmark).class(styles.reason).children(reason) : null,
            h.button
              .attr('type', 'button')
              .attr('data-fleet-why', entry.bookmark)
              .attr('aria-expanded', expanded ? 'true' : 'false')
              .attr('data-tip', 'Why the last attempt did not land')
              .attr('data-tip-side', 'bottom')
              .class(buttonClasses.ghostSm, styles.why)
              .on('click', () => LandingFleetMessage.Toggled({ bookmark: entry.bookmark }))
              .children(expanded ? 'Hide why' : 'Why'),
          ),
    )
}

const listOf = (h: Html.H<typeof LandingFleetMessage.Type>, entries: ReadonlyArray<LandingQueueEntry>, expanded: ReadonlyArray<string>) =>
  h.ul.class(panelClasses.list).children(...entries.map(entry => rowView(h, entry, expanded.includes(entry.bookmark)).key(entry.bookmark)))

const section = (
  h: Html.H<typeof LandingFleetMessage.Type>,
  input: {
    readonly id: string
    readonly title: string
    readonly note: string
    readonly entries: ReadonlyArray<LandingQueueEntry>
    readonly expanded: ReadonlyArray<string>
  },
) =>
  h.div
    .class(panelClasses.section)
    .attr('data-fleet-section', input.id)
    .children(
      h.div
        .class(panelClasses.sectionHead)
        .children(h.h2.class(panelClasses.sectionTitle).children(input.title), h.p.class(panelClasses.sectionNote).children(input.note)),
      listOf(h, input.entries, input.expanded),
    )

const Model = Schema.Struct({
  entries: Schema.NullOr(Schema.Array(LandingQueueEntry)),
  error: Schema.String,
  expanded: Schema.Array(Schema.String),
})
type Model = typeof Model.Type

/** `landing.queue`, turned into the two messages the panel knows: what it read, or why it could not. */
const read = (client: Context.Service.Shape<typeof KernelClient>) =>
  client.invoke(landingQueue, {}).pipe(
    Effect.match({
      onSuccess: entries => LandingFleetMessage.Loaded({ entries: [...entries] }),
      onFailure: error => LandingFleetMessage.Failed({ message: `The fleet queue could not be read (${describeError(error)}).` }),
    }),
  )

export class LoadLandingFleet extends Command.Service<LoadLandingFleet>()('landing-fleet/Load', {
  args: {},
  success: LandingFleetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.map(KernelClient, client => () => read(client)))
}

const Def = Html.component({ name: 'FleetLandingQueue', model: Model, message: LandingFleetMessage, events: IslandEvents })

export const LandingFleetNoDeps = Def.make({
  init: $ => $.set({ entries: null, error: '', expanded: [] }).run(LoadLandingFleet.make()),
  update: {
    Loaded: ($, { entries }) => $.evolve({ entries: entries, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Toggled: ($, { bookmark }) =>
      $.evolve({
        expanded: $.model.expanded.includes(bookmark) ? $.model.expanded.filter(open => open !== bookmark) : [...$.model.expanded, bookmark],
      }),
    Refresh: $ => $.evolve({ error: '' }).run(LoadLandingFleet.make()),
  },
  view: (h, model) => {
    const entries = model.entries
    const running = entries?.filter(entry => entry.status === 'running') ?? []
    const waiting = entries?.filter(entry => entry.status !== 'running') ?? []
    return h.section
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Fleet landing queue',
          subtitle: 'The lead’s land queue, read from its files: what lands now, what waits its turn, and why the last attempt refused.',
          count: entries === null ? undefined : entries.length,
          actions: [h.button.attr('type', 'button').class(buttonClasses.secondarySm).on('click', LandingFleetMessage.Refresh()).children('Refresh')],
        }),
        model.error === ''
          ? entries === null
            ? PanelParts.loading(h, { label: 'Reading the fleet queue', marker: 'data-fleet-loading' })
            : entries.length === 0
              ? PanelParts.empty(h, {
                  icon: panelIcons.branch,
                  marker: 'data-fleet-empty',
                  title: 'The queue is empty',
                  text: 'Nothing is queued to land yet.',
                })
              : h.div.class(panelClasses.section).children(
                  running.length === 0
                    ? null
                    : section(h, {
                        id: 'running',
                        title: 'Landing now',
                        note: 'The lane gating this batch, and the lander it runs on.',
                        entries: running,
                        expanded: model.expanded,
                      }),
                  section(h, { id: 'waiting', title: 'In line', note: 'Popped top first, in this order.', entries: waiting, expanded: model.expanded }),
                )
          : h.div.attr('data-fleet-error', '').children(
              PanelParts.error(h, {
                message: model.error,
                recovery: 'Point this installation at the fleet’s queue files in Settings, then refresh.',
                action: { label: 'Refresh', onPress: LandingFleetMessage.Refresh() },
              }),
            ),
      )
  },
})

export const LandingFleet = LandingFleetNoDeps.pipe(Component.provide([LoadLandingFleet.layer], { local: true }))

export default { component: LandingFleet, events: IslandEvents } satisfies IslandModule
