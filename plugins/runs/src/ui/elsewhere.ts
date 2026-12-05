import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { srOnly } from '@maocode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { type DescribedError, explainError } from '@maocode/web-plugin/errors'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { type ElsewherePlace, ElsewhereReport, elsewherePlaces, elsewhereProbed } from '../contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The "Running elsewhere" panel (batch T, §2.1 of the team plan): what runs on the servers I reach, the machines I
 * paired, the fleet workers and the threads I hold a cached view of — the one place a person or an agent asks "what is
 * running there now" instead of `mao status` on each peer by hand.
 *
 * `runs.elsewhere` answers it, and this panel only draws: without `probe` the operation reads this installation alone
 * and touches no network, and `Check now` asks again with `{ probe: true }`, which is the one moment a peer gets dialled.
 * Nothing here runs on a timer, for the same reason the operation keeps its network half opt-in.
 *
 * An Effect UI island (`apps/web/src/web/effect-ui/island.ts`): it reads through the page's own connection and the
 * shell gives it a palette row and a panel kind from the plugin's own `ui-metadata.ts` (`contributeUi`), never a line in
 * `apps/web`.
 *
 * The operation is reached by id through `invokeById` and its own `ElsewhereReport` is decoded, then turned into rows by
 * `elsewherePlaces` — the same reading the TUI draws — so the panel keeps working on a kernel whose runs plugin predates
 * `runs.elsewhere`: what answers nothing is a notice naming the update, never a broken panel. Navigating to a thread uses the island's one upward event
 * (`IslandEvents.OpenPanel`) and the thread URL key, never `location`: the shell owns the address bar.
 */

/**
 * One place work runs, as `runs.elsewhere` answers it. `kind` names where it is (`server`, `peer`, `worker`, `thread`,
 * `team`), `state` what the answer can say about it (`running`, `idle`, `unreachable`, `unknown`), and `thread` the
 * thread a row opens — `null` on a machine nobody can open a thread on.
 */
export const ElsewhereRow = Schema.Struct({
  /** What makes the row one row: a server name, a peer id, a worker id, a thread id. */
  id: Schema.String,
  /** What a person calls it: the server's name, the machine's, the thread's title. */
  title: Schema.String,
  kind: Schema.String,
  state: Schema.String,
  thread: Schema.NullOr(Schema.String),
  /** How many runs the answer counts there, `0` when nothing runs or nothing was probed. */
  runs: Schema.Number,
  /** The one next step when the row is not reachable, or what the row leaves out. */
  hint: Schema.NullOr(Schema.String),
  /**
   * `true` when the row's state is only the cache this installation keeps: a shared or team row that no check answered.
   * A live check that refused or timed out still answered about the place, so its row shows that answer instead.
   */
  cached: Schema.Boolean,
})
export type ElsewhereRow = typeof ElsewhereRow.Type

/** The panel's reading of `runs.elsewhere`: every place it knows about, and whether the peers were actually asked. */
export const ElsewhereAnswer = Schema.Struct({
  rows: Schema.Array(ElsewhereRow),
  /** `true` once a probe ran: `false` is a local read, and the panel says so rather than reading a silence as idle. */
  probed: Schema.Boolean,
})
export type ElsewhereAnswer = typeof ElsewhereAnswer.Type

/** This panel's shareable state: its filter (`p.elsewhere.<panel>.q`). */
export const elsewhereUrl = PanelUrl.make({ plugin: 'elsewhere', fields: { q: Schema.String }, defaults: { q: '' } })

export const ElsewhereMessage = UiSchema.TaggedEnum({
  /** This panel's URL state, as it opened or as Back and Forward left it. */
  ReadUrl: { q: Schema.String },
  Loaded: { answer: ElsewhereAnswer },
  Failed: { message: Schema.String },
  TypedQuery: { value: Schema.String },
  ClickedCheck: {},
  ClickedOpen: { thread: Schema.String },
})

/** `runs.elsewhere`: what runs on the places this installation knows, with `probe` asking each peer once. */
export class LoadElsewhere extends Command.Service<LoadElsewhere>()('runs-island/LoadElsewhere', {
  args: { probe: Schema.Boolean },
  success: ElsewhereMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ probe }: { readonly probe: boolean }) =>
        client.invokeById('runs.elsewhere', { probe }).pipe(
          Effect.flatMap(value => Schema.decodeUnknownEffect(ElsewhereReport)(value)),
          Effect.match({
            onSuccess: report => ElsewhereMessage.Loaded({ answer: answerOf(report) }),
            onFailure: error => ElsewhereMessage.Failed({ message: unmet(explainError(error)) }),
          }),
        )
    }),
  )
}

/** The source a place came from, read off the report's own id: `shared`, `team`, `run`, `server`, `worker`, … */
const sourceOf = (place: ElsewherePlace): string => place.id.slice(0, place.id.indexOf(':'))

/**
 * Whether a row's state is only this installation's cache: a shared or team row whose own place id no check answered,
 * and whose exact resource no live row named. A check that refused, timed out or stopped early still answered about
 * the place it names, so that row draws the check's answer rather than the cache's — and a team row, which no check
 * asks, stays cached until a live row names the very thread the feed listed.
 */
const fromCache = (place: ElsewherePlace, report: ElsewhereReport): boolean => {
  const source = sourceOf(place)
  if (source !== 'shared' && source !== 'team') return false
  if (report.probes?.[place.id] !== undefined) return false
  // `elsewherePlaces` folds a live row into the cached row that already names its thread, so that row was answered.
  return !(report.runs ?? []).some(row => row.owner === place.detail && row.threadId === place.thread)
}

export const answerOf = (report: ElsewhereReport): ElsewhereAnswer => ({
  rows: elsewherePlaces(report).map(place => ({
    id: place.id,
    title: place.label,
    kind: place.kind,
    state: place.state,
    thread: place.thread,
    runs: place.runs,
    hint: place.hint,
    cached: fromCache(place, report),
  })),
  probed: elsewhereProbed(report),
})

/**
 * A failure this panel can name, in the panel's words: the two ways `runs.elsewhere` is out of reach have two different
 * fixes — a refused read is an access decision, a missing operation is an outdated plugin — so they never share a
 * sentence, and anything else keeps the page's own words.
 */
export const unmet = (explained: DescribedError): string =>
  explained.tag === 'OperationDenied'
    ? 'This connection may not read `runs.elsewhere`: ask this installation’s owner for the access grant, then Check now.'
    : explained.tag === 'ResolutionError'
      ? 'This installation’s runs plugin does not answer `runs.elsewhere` yet: update it, then Check now.'
      : explained.text

const styles = {
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'sm', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const ElsewhereModel = Schema.Struct({
  rows: Schema.Array(ElsewhereRow),
  /** `false`: the answer came from this installation alone, so a silent peer is not drawn as idle. */
  probed: Schema.Boolean,
  /** `false` until an answer arrived: a panel still asking knows no place yet, which is not "nothing runs". */
  answered: Schema.Boolean,
  /** The last answer came from an explicit `Check now`, so `probed: false` there means the live check was unavailable. */
  checked: Schema.Boolean,
  /** The filter this instance holds: what narrows the rows, and nothing of the other panels of this kind. */
  query: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type ElsewhereModel = typeof ElsewhereModel.Type

const ElsewhereDef = Html.component({ name: 'Elsewhere', model: ElsewhereModel, message: ElsewhereMessage, events: IslandEvents })

/** “server linux”, “peer mac-mini”: where the row is, then what a person calls it. */
const heading = (row: ElsewhereRow): string => (row.title.toLowerCase().startsWith(`${row.kind.toLowerCase()} `) ? row.title : `${row.kind} ${row.title}`)

/**
 * What the row says under its title: its state, then how many runs the answer counts there — and `cached` when that
 * state is the cache this installation keeps rather than a check's answer, so a cached team row is never read as live.
 */
const facts = (row: ElsewhereRow): string =>
  `${row.runs === 0 ? row.state : `${row.state} · ${TextKit.plural({ count: row.runs, one: 'run' })}`}${row.cached ? ' · cached' : ''}`

/** What the answer covered, or nothing while none arrived: a local read says so, and a check that reached no peer says that. */
const notice = (model: ElsewhereModel): string => {
  if (!model.answered || model.probed) return ''
  return model.checked
    ? 'Live check unavailable on this connection: this server answered from its own data and asked no peer.'
    : 'Checked this installation only: Check now also asks each server and peer. Nothing is dialled until you do.'
}

/**
 * What an answer with no rows means: a cached local answer lists no place yet and asks for the check, while a probed
 * answer reports what the places it reached said — never that everywhere is idle. Nothing while the first read is out.
 */
const emptyLine = (model: ElsewhereModel): string =>
  model.probed ? 'No active work reported by the places checked' : 'No places known here · Check now to ask paired places'

/** The rows the filter leaves: a row matches on what it is called, where it is, and its state. */
const visible = (model: ElsewhereModel): ReadonlyArray<ElsewhereRow> => {
  const query = model.query.trim().toLowerCase()
  if (query === '') return model.rows
  return model.rows.filter(row => `${row.id} ${row.kind} ${row.title} ${row.state}`.toLowerCase().includes(query))
}

/** One place: where and what it is, its state, the hint that explains it, and the thread it opens when it has one. */
const rowView = ElsewhereDef.fragment((h, model: ElsewhereModel, row: ElsewhereRow) => {
  const thread = row.thread
  return h.li
    .key(row.id)
    .attr('data-elsewhere', row.id)
    .class(styles.row)
    .children(
      h.div.class(styles.head).children(h.span.class(styles.title).children(heading(row)), h.span.class(styles.facts).children(facts(row))),
      row.hint === null ? [] : h.p.attr('data-elsewhere-hint', row.id).class(styles.hint).children(row.hint),
      // A machine has no thread to open: the row stays one line instead of offering an action that goes nowhere.
      thread === null
        ? []
        : h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ElsewhereMessage.ClickedOpen({ thread }) })
              .attr('data-elsewhere-open', row.id)
              .attr('aria-label', `Open the thread running on ${heading(row)}`)
              .class(buttonClasses.secondarySm)
              .children('Open thread'),
          ),
    )
})

export const ElsewhereNoDeps = ElsewhereDef.make({
  // One local read at mount, no network: the probe is the only thing that dials a peer, and only a person asks for it.
  init: $ =>
    $.set({ rows: [], probed: false, answered: false, checked: false, query: '', error: '', busy: true }).run(
      LoadElsewhere.make({ probe: false }),
      elsewhereUrl.load(values => ElsewhereMessage.ReadUrl(values)),
    ),
  update: {
    Loaded: ($, { answer }) => $.evolve({ rows: answer.rows, probed: answer.probed, answered: true, busy: false, error: '' }),
    // A refresh that fails keeps the last good read: the rows a person already sees are still the last thing known.
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ReadUrl: ($, { q }) => $.evolve({ query: q }),
    TypedQuery: ($, { value }) => $.evolve({ query: value }).run(elsewhereUrl.save({ q: value })),
    ClickedCheck: $ => $.evolve({ busy: true, error: '', checked: true }).run(LoadElsewhere.make({ probe: true })),
    // One upward event, never a navigation: the shell owns the address bar and the panel that opens.
    ClickedOpen: ($, { thread }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: thread } })),
  },
  subscriptions: () => [Subscription.make('elsewhereUrl', elsewhereUrl.changes.pipe(Stream.map(values => ElsewhereMessage.ReadUrl(values))))],
  view: (h, model) => {
    const rows = visible(model)
    const filtered = model.query.trim() !== ''
    const noticeLine = notice(model)
    return h.section
      .attr('id', 'elsewhere-panel')
      .attr('data-elsewhere-panel', '')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Running elsewhere',
          count: model.answered && model.error === '' ? model.rows.length : undefined,
          subtitle: 'Threads running on paired servers and peers.',
          actions: [
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ElsewhereMessage.ClickedCheck() })
              .attr('data-elsewhere-probe', '')
              .class(buttonClasses.secondarySm)
              .children('Check now'),
          ],
        }),
        model.error === ''
          ? h.p.attr('id', 'elsewhere-error').attr('data-elsewhere-error', '')
          : h.div
              .attr('id', 'elsewhere-error')
              .attr('data-elsewhere-error', '')
              .children(PanelParts.error(h, { message: model.error })),
        noticeLine === ''
          ? []
          : h.p.attr('id', 'elsewhere-notice').attr('data-elsewhere-notice', '').attr('role', 'status').class(panelClasses.notice).children(noticeLine),
        h.label.class(panelClasses.toolbar).children(
          h.span.class(srOnly).children('Filter places'),
          h.input
            .class(panelClasses.search)
            .attr('id', 'elsewhere-filter')
            .attr('data-elsewhere-filter', '')
            .attr('type', 'search')
            .attr('aria-label', 'Filter places')
            .attr('placeholder', 'name, kind or state')
            .value(model.query)
            .on('input', ({ value }) => ElsewhereMessage.TypedQuery({ value })),
        ),
        filtered && model.answered ? h.p.class(panelClasses.note).children(`${rows.length} of ${model.rows.length} places match “${model.query.trim()}”.`) : [],
        rows.length === 0
          ? model.error !== '' || !model.answered
            ? // A read that has not answered draws no claim at all: the panel is still asking, so nothing is known yet.
              []
            : filtered
              ? // An empty answer and an empty filter read differently: the recovery is clearing the filter.
                h.div.attr('data-elsewhere-empty', '').children(
                  PanelParts.empty(h, {
                    icon: panelIcons.search,
                    title: `No place matches “${model.query.trim()}”`,
                    text: 'Clear the filter to see them all.',
                  }),
                )
              : h.div.attr('data-elsewhere-empty', '').children(PanelParts.empty(h, { icon: panelIcons.box, title: emptyLine(model) }))
          : h.ul
              .attr('id', 'elsewhere-list')
              .attr('data-elsewhere-list', '')
              .class(panelClasses.list)
              .children(...rows.map(row => rowView(h, model, row))),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ElsewhereEvents = IslandEvents

/** Running elsewhere on Effect UI: its one read runs through the page's connection, and a row opens a thread. */
export const Elsewhere = ElsewhereNoDeps.pipe(Component.provide([LoadElsewhere.layer]))

export default { component: Elsewhere, events: ElsewhereEvents } satisfies IslandModule
