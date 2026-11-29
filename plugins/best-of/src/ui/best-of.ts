import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { threadsList } from '@maocode/threads/contracts'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { BestOfBatch, BestOfComparison, type BestOfEvidence, bestofCompare, bestofGet, bestofList } from '../contracts.ts'

/**
 * The Best-of panel (work order N2): one task fanned out to N attempts, side by side, so a person can pick one. The
 * batch list comes from `bestof.list`, opening one reads the batch (`bestof.get`) and its evidence
 * (`bestof.compare`): every candidate's run state, diffstat, check verdict and cost, then the deterministic ranking with
 * the reason behind each step.
 *
 * Nothing here decides: the ranking is evidence, and the actions that remove a workspace (keep one, discard the rest;
 * cancel a running fan-out) ask first and name what goes. Keeping hands the workspace to `workspaces.integrate` — the
 * op the comparison note names — and never merges on its own.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's own connection, and the shell gives it a
 * palette row and a panel kind (`ui-metadata.ts`, loaded only when the panel first opens).
 */

/** How many recent threads the batch list looks in: `bestof.list` is per coordinator thread, so the panel asks each. */
const threadWindow = 12

export const BestOfMessage = UiSchema.TaggedEnum({
  Loaded: { batches: Schema.Array(BestOfBatch) },
  ClickedOpen: { batch: Schema.String },
  Opened: { batch: BestOfBatch, comparison: BestOfComparison },
  Closed: {},
  Failed: { message: Schema.String },
})

/** The batches of the recent threads, newest first: `bestof.list` names one coordinator thread, the panel lists them all. */
export class LoadBatches extends Command.Service<LoadBatches>()('best-of-island/LoadBatches', {
  args: {},
  success: BestOfMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.gen(function* () {
          const page = yield* client.invoke(threadsList, { limit: threadWindow })
          const perThread = yield* Effect.forEach(page.threads, thread => client.invoke(bestofList, { threadId: thread.id }), { concurrency: 4 })
          return BestOfMessage.Loaded({ batches: perThread.flat().toSorted((left, right) => right.createdAt - left.createdAt) })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => BestOfMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One batch: what it is (`bestof.get`), then every attempt's evidence side by side (`bestof.compare`). */
export class OpenBatch extends Command.Service<OpenBatch>()('best-of-island/OpenBatch', {
  args: { batch: Schema.String },
  success: BestOfMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ batch }: { readonly batch: string }) =>
        Effect.gen(function* () {
          const opened = yield* client.invoke(bestofGet, { batch })
          const comparison = yield* client.invoke(bestofCompare, { batch: opened.id })
          return BestOfMessage.Opened({ batch: opened, comparison })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => BestOfMessage.Failed({ message: describeError(error) }),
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
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', fontFamily: 'mono', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  detail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    padding: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  // Side by side where the panel is wide, stacked where it is not: a phone shows one attempt under the other.
  candidates: css.class({ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(14rem, 1fr))', gap: 1.25, minWidth: 0 }),
  candidate: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    minWidth: 0,
  }),
  candidateHead: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }),
  candidateTitle: css.class({ fontWeight: 'medium', fontSize: 'sm', overflowWrap: 'anywhere' }),
  line: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  workspace: css.class({ margin: 0, color: 'fg-muted', fontSize: '2xs', fontFamily: 'mono', overflowWrap: 'anywhere' }),
}

const BestOfModel = Schema.Struct({
  batches: Schema.Array(BestOfBatch),
  /** The batch whose detail is drawn; `''` when none is open. */
  openId: Schema.String,
  opened: Schema.NullOr(BestOfBatch),
  comparison: Schema.NullOr(BestOfComparison),
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
})

type BestOfModel = typeof BestOfModel.Type

/** `2026-11-29 09:04` in UTC: the same moment in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What the list says under a batch's task: how many attempts, the revision they shared, and when it started. */
const batchFacts = (batch: BestOfBatch): string => {
  const parts: Array<string> = [
    `${batch.candidates.length} attempt${batch.candidates.length === 1 ? '' : 's'}`,
    `base ${batch.base === null ? 'shared' : batch.base.slice(0, 8)}`,
    moment(batch.createdAt),
  ]
  if (batch.cancelledAt !== null) parts.push('cancelled')
  return parts.join(' · ')
}

/** One attempt's patch, as a person compares it: how many files, and the lines each side gained or lost. */
const diffstatLine = (evidence: BestOfEvidence): string => {
  const diffstat = evidence.diffstat
  if (diffstat === null) return 'no diffstat yet'
  const files = `${diffstat.files.length} file${diffstat.files.length === 1 ? '' : 's'}`
  return `${files} +${diffstat.added}/-${diffstat.removed}${diffstat.truncated ? ' (patch cut)' : ''}`
}

/** What the project's own checks said, or that nobody ran them. */
const checksLine = (evidence: BestOfEvidence): string => {
  const checks = evidence.checks
  if (checks === null) return 'checks not run'
  return checks.done ? `checks passed · ${checks.freshness}` : `checks not passing: ${checks.reason}`
}

/** What the attempt cost, or that nothing recorded it. */
const usageLine = (evidence: BestOfEvidence): string => {
  const usage = evidence.usage
  if (usage === null) return 'no usage recorded'
  const cost = `$${(usage.costMicros / 1_000_000).toFixed(2)}`
  const estimated = usage.estimatedCalls === 0 ? '' : ` (${usage.estimatedCalls} estimated)`
  return `${usage.calls} call${usage.calls === 1 ? '' : 's'} · ${cost}${estimated} · ${usage.inputTokens} in / ${usage.outputTokens} out`
}

/** How the attempt's run ended, in the run's own words. */
const stateLine = (evidence: BestOfEvidence): string => (evidence.reason === null ? `run ${evidence.state}` : `run ${evidence.state}: ${evidence.reason}`)

const BestOfDef = Html.component({ name: 'BestOf', model: BestOfModel, message: BestOfMessage, events: IslandEvents })

/** One batch in the list: its task, the facts that tell two batches apart, and the way into its attempts. */
const batchView = BestOfDef.fragment((h, model: BestOfModel, batch: BestOfBatch) =>
  h.li
    .attr('data-batch', batch.id)
    .class(styles.row)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.attr('data-batch-task', '').class(styles.title).children(batch.task),
          h.span.attr('data-batch-facts', '').class(styles.facts).children(batchFacts(batch)),
        ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BestOfMessage.ClickedOpen({ batch: batch.id }) })
          .attr('data-best-of-action', 'open')
          .class(buttonClasses.primarySm)
          .children(model.openId === batch.id ? 'Reopen' : 'Compare'),
      ),
    ),
)

/** One attempt's card: its label, how its run ended, what it changed, what the checks said and what it cost. */
const candidateView = BestOfDef.fragment((h, evidence: BestOfEvidence) =>
  h.article
    .attr('data-candidate', String(evidence.index))
    .class(styles.candidate)
    .children(
      h.div.class(styles.candidateHead).children(
        h.span
          .attr('data-candidate-label', '')
          .class(styles.candidateTitle)
          .children(`${evidence.index + 1}. ${evidence.label}`),
        h.span
          .attr('data-candidate-model', '')
          .class(styles.facts)
          .children(evidence.model ?? 'default model'),
      ),
      h.p.attr('data-candidate-state', evidence.state).class(styles.line).children(stateLine(evidence)),
      h.p.attr('data-candidate-diffstat', '').class(styles.line).children(diffstatLine(evidence)),
      h.p.attr('data-candidate-checks', '').class(styles.line).children(checksLine(evidence)),
      h.p.attr('data-candidate-usage', '').class(styles.line).children(usageLine(evidence)),
      h.p
        .attr('data-candidate-workspace', '')
        .class(styles.workspace)
        .children(evidence.workspace ?? 'shared workspace: this attempt has none of its own'),
    ),
)

/** The open batch, below the list: its task, every attempt side by side, and the way to close it again. */
const detailView = BestOfDef.fragment((h, model: BestOfModel) => {
  const opened = model.opened
  const comparison = model.comparison
  if (opened === null || comparison === null) return []
  return h.div
    .attr('data-best-of-detail', opened.id)
    .class(styles.detail)
    .children(
      h.div.class(styles.head).children(
        h.span.attr('data-detail-task', '').class(styles.title).children(opened.task),
        h.span
          .attr('data-detail-facts', '')
          .class(styles.facts)
          .children(`${opened.project} · ${batchFacts(opened)}`),
      ),
      h.div
        .attr('data-best-of-candidates', '')
        .class(styles.candidates)
        .children(...comparison.candidates.map(evidence => candidateView(h, evidence))),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: BestOfMessage.Closed() })
          .attr('data-best-of-action', 'close')
          .class(buttonClasses.ghostSm)
          .children('Close'),
      ),
    )
})

export const BestOfNoDeps = BestOfDef.make({
  init: $ =>
    $.set({
      batches: [],
      openId: '',
      opened: null,
      comparison: null,
      busy: false,
      notice: '',
      error: '',
    }).run(LoadBatches.make()),
  update: {
    Loaded: ($, { batches }) => $.evolve({ batches: [...batches], busy: false, error: '' }),
    ClickedOpen: ($, { batch }) => $.evolve({ busy: true, notice: '', error: '' }).run(OpenBatch.make({ batch })),
    Opened: ($, { batch, comparison }) => $.evolve({ busy: false, openId: batch.id, opened: batch, comparison, error: '' }),
    Closed: $ => $.evolve({ openId: '', opened: null, comparison: null }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'best-of-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === '' ? h.p.attr('id', 'best-of-error') : h.p.attr('id', 'best-of-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.batches.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error === ''
            ? h.p
                .attr('id', 'best-of-empty')
                .class(settingsNote)
                .children(
                  'No fan-out yet: `mao best-of start --task "fix the failing test"` runs one task in as many workspaces as you ask, and it lands here.',
                )
            : []
          : h.ul
              .attr('id', 'best-of-list')
              .class(styles.list)
              .children(...model.batches.map(batch => batchView(h, model, batch))),
        detailView(h, model),
      ),
})

/** Best of on Effect UI: every read goes through the page's own connection. */
export const BestOf = BestOfNoDeps.pipe(Component.provide([LoadBatches.layer, OpenBatch.layer]))

export const BestOfEvents = IslandEvents

export default { component: BestOf, events: BestOfEvents } satisfies IslandModule
