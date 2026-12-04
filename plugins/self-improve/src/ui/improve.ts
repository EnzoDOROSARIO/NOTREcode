import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { improveApply, improveDismiss, improveProposals, improveReview, Proposal } from '../contracts.ts'
import { Effect, Layer, Schema } from 'effect'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * Settings › Improve (`plans/ui-parity.md` §4.15): the open proposals the self-improve plugin raised, each with the
 * evidence it cites and the before/after proof that decides whether it may land, Run review (`improve.review`), and
 * Apply / Dismiss behind their questions. The CLI and the palette could reach these operations and printed text; a
 * proposal's evidence and proof had nowhere to be read before it was applied, so the section is a view, not a form.
 *
 * Apply is the one command here that writes files: it is human-only (the button asks first and shows what it will
 * touch), it sends `confirm: true` and nothing else, and the settled row says what it changed. A proposal without a
 * proof is drawn without an Apply button because `improve.apply` refuses it: tracked work, never a blind write.
 */

export const ImproveMessage = UiSchema.TaggedEnum({
  Loaded: { proposals: Schema.Array(Proposal) },
  /** What `improve.review` raised, with the review's warnings: the proposals join the list, nothing re-reads. */
  Reviewed: { proposals: Schema.Array(Proposal), warnings: Schema.Array(Schema.String) },
  /** The proposal the command returned, with its resolution: the row leaves the open list and the notice says why. */
  Applied: { proposal: Proposal },
  Dismissed: { proposal: Proposal },
  TypedReason: { value: Schema.String },
  ClickedReview: {},
  ClickedApply: { id: Schema.String },
  ClickedDismiss: { id: Schema.String },
  Cancelled: {},
  Confirmed: {},
  Failed: { message: Schema.String },
})

/** `improve.proposals`: the open ones, newest first. Settled proposals (applied, accepted, dismissed) are the CLI's and `improve.verdict`'s. */
export class LoadProposals extends Command.Service<LoadProposals>()('improve-island/LoadProposals', {
  args: {},
  success: ImproveMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(improveProposals, { status: 'open', limit: 50 }).pipe(
          Effect.match({
            onSuccess: ({ proposals }) => ImproveMessage.Loaded({ proposals }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `improve.review`: recurring friction becomes proposals. Deterministic rules only unless the installation pays for the model review. */
export class RunReview extends Command.Service<RunReview>()('improve-island/RunReview', {
  args: {},
  success: ImproveMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(improveReview, {}).pipe(
          Effect.match({
            onSuccess: ({ proposals, warnings }) => ImproveMessage.Reviewed({ proposals, warnings }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `improve.apply`: the one write. `confirm: true` is not a default anywhere: the section only sends it after its question. */
/** Apply asks first: a person answers it in the page dialog, and their answer is `Confirmed` or `Cancelled`. */
export class AskConfirm extends Command.Service<AskConfirm>()('improve-island/AskConfirm', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String, danger: Schema.Boolean },
  success: ImproveMessage,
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
        askPerson<typeof ImproveMessage.Type>(dialogs, {
          plugin: 'self-improve',
          title,
          body,
          confirmLabel,
          tone: danger ? 'danger' : 'primary',
          yes: ImproveMessage.Confirmed(),
          no: ImproveMessage.Cancelled(),
          busy: message => ImproveMessage.Failed({ message }),
        })
    }),
  )
}

export class ApplyProposal extends Command.Service<ApplyProposal>()('improve-island/ApplyProposal', {
  args: { id: Schema.String },
  success: ImproveMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(improveApply, { id, confirm: true }).pipe(
          Effect.match({
            onSuccess: proposal => ImproveMessage.Applied({ proposal }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `improve.dismiss`: the reason is required, so the question asks for one and the button waits for it. */
export class DismissProposal extends Command.Service<DismissProposal>()('improve-island/DismissProposal', {
  args: { id: Schema.String, reason: Schema.String },
  success: ImproveMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, reason }: { readonly id: string; readonly reason: string }) =>
        client.invoke(improveDismiss, { id, reason }).pipe(
          Effect.match({
            onSuccess: proposal => ImproveMessage.Dismissed({ proposal }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'xs', fontSize: '2xs', fontWeight: 'medium' } as const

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
  head: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }),
  target: css.class(pillBase, { backgroundColor: 'accent-subtle', color: 'accent-ink', textTransform: 'uppercase', letterSpacing: 'open' }),
  title: css.class({ flex: '1 1 auto', minWidth: '0px', margin: 0, fontSize: 'md', fontWeight: 'semibold', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  text: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted', overflowWrap: 'anywhere' }),
  samples: css.class({ margin: 0, paddingInline: 2, fontSize: 'sm', fontFamily: 'mono', color: 'fg-muted', overflowWrap: 'anywhere' }),
  proof: css.class({
    margin: 0,
    padding: 0,
    listStyle: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    fontSize: 'sm',
    fontFamily: 'mono',
    overflowWrap: 'anywhere',
  }),
  proofStep: css.class({ color: 'fg-muted', fontSize: 'xs', textTransform: 'uppercase', letterSpacing: 'open', marginRight: 1 }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, marginBottom: 1.5 }),
  confirm: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    marginTop: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  reasonField: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _focusVisible: { borderColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
}

const ImproveModel = Schema.Struct({
  proposals: Schema.Array(Proposal),
  /** The row whose question is open and which question it is; `null` when none is. */
  pending: Schema.NullOr(Schema.Struct({ id: Schema.String, kind: Schema.Literals(['apply', 'dismiss']) })),
  /** The dismissal's reason, kept while the question is open and cleared when it closes. */
  reason: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type ImproveModel = typeof ImproveModel.Type
type ProposalRow = typeof Proposal.Type

const ImproveDef = Html.component({ name: 'Improve', model: ImproveModel, message: ImproveMessage, events: IslandEvents })

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/** What the row can tell without the stored samples: the counts and which engine proposed it. */
const factsOf = (proposal: ProposalRow): string =>
  `${plural(proposal.hits, 'hit', 'hits')} · ${plural(proposal.threads, 'thread', 'threads')} · ${proposal.source}`

/** The events the proposal cites; `maxEvents` pruning deleted the events themselves, so the ids are what is left. */
const evidenceOf = (proposal: ProposalRow): string => {
  const cited = proposal.evidence?.length ?? 0
  return cited === 0 ? 'No event cited' : `${plural(cited, 'event', 'events')} cited`
}

/** The question Apply asks: what the write touches, and how to undo it. */
const applyNote = (proposal: ProposalRow, patch: boolean): string =>
  patch
    ? `Apply “${proposal.title}”? The patch is written into this working copy through fs.applyPatch: \`jj diff\` shows it and \`jj restore <paths>\` reverses it.`
    : `Apply “${proposal.title}”? It carries no patch: the proposal is marked accepted as tracked work, and no file changes.`

/** One row: what the proposal says, the evidence behind it, its proof, and the two questions it can ask. */
const proposalRow = ImproveDef.fragment((h, model: ImproveModel, proposal: ProposalRow) => {
  return h.li
    .key(proposal.id)
    .attr('data-proposal', proposal.id)
    .attr('data-proposal-target', proposal.target)
    .attr('data-proposal-status', proposal.status)
    .class(styles.row)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(styles.target).children(proposal.target),
          h.h3.attr('data-proposal-title', proposal.id).class(styles.title).children(proposal.title),
          h.span.attr('data-proposal-facts', proposal.id).class(styles.facts).children(factsOf(proposal)),
        ),
      h.p.attr('data-proposal-rationale', proposal.id).class(styles.text).children(proposal.rationale),
      // Samples are untrusted text copied from an error or a message: rendered as text, never as a link or markup.
      proposal.samples.length === 0 ? [] : h.p.attr('data-proposal-samples', proposal.id).class(styles.samples).children(proposal.samples.join(' · ')),
      h.p.attr('data-proposal-evidence', proposal.id).class(styles.text).children(evidenceOf(proposal)),
      proposal.proof == null
        ? h.p.attr('data-proposal-noproof', proposal.id).class(settingsNote).children('No proof: improve.apply refuses this one, so it stays tracked work.')
        : h.ul
            .attr('data-proposal-proof', proposal.id)
            .class(styles.proof)
            .children(
              h.li.children(
                h.span.class(styles.proofStep).children('before'),
                h.span.attr('data-proposal-proof-before', proposal.id).children(proposal.proof.before),
              ),
              h.li.children(
                h.span.class(styles.proofStep).children('after'),
                h.span.attr('data-proposal-proof-after', proposal.id).children(proposal.proof.after),
              ),
            ),
      h.div.class(styles.actions).children(
        proposal.proof == null
          ? []
          : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.ClickedApply({ id: proposal.id }) })
              .attr('data-proposal-action', 'apply')
              .class(buttonClasses.primarySm)
              .children('Apply'),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.ClickedDismiss({ id: proposal.id }) })
          .attr('data-proposal-action', 'dismiss')
          .class(buttonClasses.secondarySm)
          .children('Dismiss'),
      ),
      model.pending !== null && model.pending.id === proposal.id && model.pending.kind === 'dismiss' ? dismissView(h, model, proposal) : [],
    )
})

/**
 * Dismiss asks for the reason it stores, so it is a form in the row; Apply is a yes or no, asked in the page dialog
 * (`AskConfirm`) with the write it makes and the way back.
 */
const dismissView = ImproveDef.fragment((h, model: ImproveModel, proposal: ProposalRow) =>
  h.div
    .attr('data-confirm', proposal.id)
    .attr('role', 'group')
    .attr('aria-label', `Dismiss ${proposal.title}`)
    .class(styles.confirm)
    .children(
      h.p
        .attr('data-confirm-note', proposal.id)
        .class(settingsNote)
        .children(`Dismiss “${proposal.title}”? Its key is proposed again only after new evidence arrives, and the reason is kept beside it.`),
      h.label
        .class(styles.field)
        .attr('for', 'improve-reason')
        .children(
          'Reason',
          h.input
            .attr('id', 'improve-reason')
            .attr('type', 'text')
            .attr('aria-label', 'Why this proposal is dismissed')
            .attr('placeholder', 'one provider outage, already fixed by hand…')
            .class(styles.reasonField)
            .value(model.reason)
            .on('input', ({ value }) => ImproveMessage.TypedReason({ value })),
        ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || model.reason.trim() === '' }, onPress: ImproveMessage.Confirmed() })
          .attr('data-reason-confirm', proposal.id)
          .class(buttonClasses.danger)
          .children('Dismiss'),
        Button(h, { props: { type: 'button' }, onPress: ImproveMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.ghostXs)
          .children('Cancel'),
      ),
    ),
)

/** The review's answer: how many proposals it raised, and what it could not do in this pass. */
const reviewedNotice = (created: number, warnings: ReadonlyArray<string>): string =>
  `Reviewed: ${plural(created, 'new proposal', 'new proposals')}.${warnings.length === 0 ? '' : ` ${warnings.join(' ')}`}`

export const ImproveNoDeps = ImproveDef.make({
  init: $ => $.set({ proposals: [], pending: null, reason: '', notice: '', error: '', busy: true }).run(LoadProposals.make({})),
  update: {
    Loaded: ($, { proposals }) => $.evolve({ proposals, busy: false, error: '' }),
    // The proposals the review raised are open and newest: they lead the list, and a row already shown is not doubled.
    Reviewed: ($, { proposals, warnings }) =>
      $.evolve({
        proposals: [...proposals, ...$.model.proposals.filter(row => !proposals.some(raised => raised.id === row.id))],
        busy: false,
        notice: reviewedNotice(proposals.length, warnings),
        error: '',
      }),
    Applied: ($, { proposal }) =>
      $.evolve({
        proposals: $.model.proposals.filter(row => row.id !== proposal.id),
        busy: false,
        pending: null,
        notice: `Applied “${proposal.title}”. ${proposal.resolution ?? 'No patch: the proposal is tracked work now.'}`,
        error: '',
      }),
    Dismissed: ($, { proposal }) =>
      $.evolve({
        proposals: $.model.proposals.filter(row => row.id !== proposal.id),
        busy: false,
        pending: null,
        reason: '',
        notice: `Dismissed “${proposal.title}”. Its key is proposed again only after new evidence.`,
        error: '',
      }),
    TypedReason: ($, { value }) => $.evolve({ reason: value }),
    ClickedReview: $ => $.evolve({ busy: true, notice: '', error: '' }).run(RunReview.make({})),
    // One question at a time: choosing the other question on the same row asks that one instead, and the reason starts empty.
    ClickedApply: ($, { id }) => {
      const proposal = $.model.proposals.find(row => row.id === id)
      if (proposal === undefined) return $.evolve({})
      const [title = '', ...rest] = applyNote(proposal, proposal.patch !== null).split('? ')
      return $.evolve({ pending: { id, kind: 'apply' }, reason: '', notice: '', error: '' }).run(
        AskConfirm.make({
          title: `${title}?`,
          body: rest.join('? '),
          confirmLabel: proposal.patch === null ? 'Accept' : 'Apply the patch',
          danger: proposal.patch !== null,
        }),
      )
    },
    ClickedDismiss: ($, { id }) => $.evolve({ pending: { id, kind: 'dismiss' }, reason: '', notice: '', error: '' }),
    Cancelled: $ => $.evolve({ pending: null, reason: '' }),
    Confirmed: $ => {
      const pending = $.model.pending
      if (pending === null) return $.evolve({})
      return pending.kind === 'apply'
        ? $.evolve({ busy: true, pending: null, notice: '', error: '' }).run(ApplyProposal.make({ id: pending.id }))
        : $.evolve({ busy: true, pending: null, notice: '', error: '' }).run(DismissProposal.make({ id: pending.id, reason: $.model.reason.trim() }))
    },
    Failed: ($, { message }) => $.evolve({ busy: false, pending: null, reason: '', error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'improve-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === '' ? h.p.attr('id', 'improve-error') : h.p.attr('id', 'improve-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'improve-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        h.div.class(styles.toolbar).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.ClickedReview() })
            .attr('data-action', 'review')
            .class(buttonClasses.secondarySm)
            .children('Run review'),
          h.span.class(styles.text).children('Reads recorded friction only; the model review stays off until `review.enabled` is set.'),
        ),
        model.proposals.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error !== ''
            ? []
            : h.p
                .attr('id', 'improve-empty')
                .class(settingsNote)
                .children('No open proposal. Run review to turn recurring friction into one, or `mao ops run improve.signals` to read the friction first.')
          : h.ul
              .attr('id', 'improve-list')
              .class(styles.list)
              .children(...model.proposals.map(proposal => proposalRow(h, model, proposal))),
      ),
})

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ImproveEvents = IslandEvents

/** Improve on Effect UI: its Commands read, review and settle through the page's connection. */
export const Improve = ImproveNoDeps.pipe(
  Component.provide([LoadProposals.layer, RunReview.layer, ApplyProposal.layer, DismissProposal.layer, AskConfirm.layer.pipe(Layer.provide(PageDialog.layer))]),
)

export default { component: Improve, events: ImproveEvents } satisfies IslandModule
