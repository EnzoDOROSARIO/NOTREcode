import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { HealthEntry, healthDismiss, healthList } from '@maocode/observability/health'
import { DoctorReport, installationDoctor } from '@maocode/runtime/doctor-contracts'
import { Effect, Schema } from 'effect'
import { copyText } from '@maocode/web-plugin/clipboard'
import { classes, inlineError, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * The Health section (`plans/work/ui-parity.md` §4.8): the background failures `health.list` folds by `source|problem` —
 * failed usage records, inbox observers and deliveries, trace exports — each with its recovery hint and a Dismiss
 * (`health.dismiss`), plus "Run doctor" (`installation.doctor`) and what every check found. A failure that only reached
 * a log now reaches the person who can fix it. An Effect UI island (`effect-ui/island.ts`) opened as a Settings tab.
 *
 * Golden rule 11 makes the hint the next step: a hint that names a command in backticks draws that command as a copy
 * button, so the fix is one tap away instead of retyped from the screen, and every finding — one row or the whole
 * report — can be read again once its cause is fixed. A hint that names no command stays plain text.
 */

export const HealthMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(HealthEntry) },
  LoadedDoctor: { report: DoctorReport },
  ClickedDismiss: { key: Schema.String },
  Dismissed: { key: Schema.String, removed: Schema.Boolean },
  ClickedDoctor: {},
  /** A hint's command, onto the clipboard. */
  ClickedCopyHint: { text: Schema.String },
  CopiedHint: { text: Schema.String },
  /** The list read again: `key` is the finding the person was looking at, `null` for the whole list. */
  ClickedRecheck: { key: Schema.NullOr(Schema.String) },
  Failed: { message: Schema.String },
})

type HealthMessage = typeof HealthMessage.Type

/** The background failures this installation recorded, newest first, recovered ones included. */
export class LoadHealth extends Command.Service<LoadHealth>()('health-island/LoadHealth', {
  args: {},
  success: HealthMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(healthList, { includeRecovered: true }).pipe(
          Effect.match({
            onSuccess: result => HealthMessage.Loaded({ entries: result.entries }),
            onFailure: error => HealthMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `health.dismiss`: the entry goes away once its cause is fixed; a failure that repeats brings it back. */
export class Dismiss extends Command.Service<Dismiss>()('health-island/Dismiss', {
  args: { key: Schema.String },
  success: HealthMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ key }: { readonly key: string }) =>
        client.invoke(healthDismiss, { key }).pipe(
          Effect.match({
            onSuccess: result => HealthMessage.Dismissed({ key, removed: result.removed }),
            onFailure: error => HealthMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `installation.doctor`: reads the installation and says how to fix each problem; writes nothing. */
export class RunDoctor extends Command.Service<RunDoctor>()('health-island/RunDoctor', {
  args: {},
  success: HealthMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(installationDoctor, {}).pipe(
          Effect.match({
            onSuccess: report => HealthMessage.LoadedDoctor({ report }),
            onFailure: error => HealthMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** A hint's command onto the clipboard: the same text the hint shows, so what is pasted is what was read. */
export class CopyHint extends Command.Service<CopyHint>()('health-island/CopyHint', {
  args: { text: Schema.String },
  success: HealthMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }): Effect.Effect<HealthMessage> =>
      copyText(text).pipe(
        Effect.flatMap(copied =>
          Effect.succeed<HealthMessage>(
            copied ? HealthMessage.CopiedHint({ text }) : HealthMessage.Failed({ message: `Could not copy ${text} — select it and copy it by hand.` }),
          ),
        ),
      ),
    ),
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
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  problem: css.class({ margin: 0, fontSize: 'sm', overflowWrap: 'anywhere' }),
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  lastError: css.class({
    margin: 0,
    padding: 1,
    backgroundColor: 'bg-code',
    borderRadius: 'md',
    fontFamily: 'mono',
    fontSize: 'xs',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  /** A copy button is tapped with a thumb on a phone: 44 px at every width, not only under the phone breakpoint. */
  tap: css.class({ minWidth: '44px', minHeight: '44px' }),
  loading: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'fg-muted', fontSize: 'sm' }),
  loadingText: css.class({ overflowWrap: 'anywhere' }),
  // Loading is the shape of what is coming (the shell's `Loading` primitive), never a spinner.
  skeleton: css.class({ display: 'flex', flexDirection: 'column', gap: 1, width: '100%' }),
  skeletonBar: css.class({ height: '12px', borderRadius: 'xs', backgroundColor: 'bg-muted', animation: 'pulse 1.6s ease-in-out infinite' }),
  skeletonShort: css.class({ width: '54%' }),
  doctor: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  worst: css.class({ margin: 0, fontWeight: 'medium', fontSize: 'md' }),
  checks: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }),
  check: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingBlock: 0.75,
    paddingInline: 1.25,
    backgroundColor: 'bg-muted',
    borderRadius: 'md',
  }),
  checkHead: css.class({ display: 'flex', gap: 1.5, alignItems: 'baseline', flexWrap: 'wrap' }),
  checkName: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  checkStatus: css.class({ color: 'fg-muted', fontSize: 'sm' }),
}

const HealthModel = Schema.Struct({
  entries: Schema.Array(HealthEntry),
  /** The first `health.list` has not answered yet: the list is unknown, so the view says it is reading, not that it is empty. */
  loading: Schema.Boolean,
  /** The doctor's last report: `null` until Run doctor ran once. */
  doctor: Schema.NullOr(DoctorReport),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type HealthModel = typeof HealthModel.Type
type HealthRow = typeof HealthEntry.Type
type HealthFinding = DoctorReport['findings'][number]
type H = Html.Tags<HealthMessage>

const HealthDef = Html.component({ name: 'Health', model: HealthModel, message: HealthMessage, events: IslandEvents })

/** `2026-11-26 18:02` in UTC: the same moment in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const countText = (count: number): string => (count === 1 ? '1 failure(s)' : `${count} failure(s)`)

/** The command a hint names in backticks — the one line a person pastes — or `null` when the hint is all prose. */
const commandOf = (hint: string): string | null => {
  const named = /`([^`]+)`/.exec(hint)?.[1]?.trim() ?? ''
  return named === '' ? null : named
}

/** The hint's command as a copy button, or nothing at all: a hint with no command gets no empty button. */
const copyHint = (h: H, hint: string) => {
  const command = commandOf(hint)
  if (command === null) return []
  return [
    Button(h, { props: { type: 'button' }, onPress: HealthMessage.ClickedCopyHint({ text: command }) })
      .attr('data-copy-hint', command)
      .attr('data-tip', 'Copy this command')
      .class(classes(buttonClasses.secondarySm, styles.tap))
      .children(command),
  ]
}

/** How much a check asks of the reader: the failures first, then the warnings, then what passed and what never ran. */
const statusRank: Record<HealthFinding['status'], number> = { fail: 0, warn: 1, ok: 2, skipped: 3 }

/** The report's findings, worst first; ties keep the doctor's own order, which is how a person compares two runs. */
const orderedFindings = (findings: ReadonlyArray<HealthFinding>): ReadonlyArray<HealthFinding> =>
  [...findings].sort((left, right) => statusRank[left.status] - statusRank[right.status])

/** One failure: what broke, how often, what to do next, the last error it carried, and what to do about it. */
const entryRow = HealthDef.fragment((h, model: HealthModel, row: HealthRow) =>
  h.li
    .key(row.key)
    .class(styles.row)
    .attr('data-health', row.key)
    .attr('data-health-state', row.state)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(styles.title).children(row.source),
          h.span.class(styles.facts).children(`${row.state} · ${countText(row.count)} · first ${moment(row.firstAt)} · last ${moment(row.lastAt)}`),
        ),
      h.p.class(styles.problem).children(row.problem),
      h.p.class(styles.hint).children(row.hint),
      row.lastError === null ? [] : h.pre.class(styles.lastError).children(row.lastError),
      h.div.class(styles.actions).children(
        copyHint(h, row.hint),
        // The read is per installation, so this reads the whole list again: the row a person just fixed answers first.
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HealthMessage.ClickedRecheck({ key: row.key }) })
          .attr('data-health-action', 'recheck')
          .class(buttonClasses.secondarySm)
          .children('Re-check'),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HealthMessage.ClickedDismiss({ key: row.key }) })
          .attr('data-health-action', 'dismiss')
          .class(buttonClasses.secondarySm)
          .children('Dismiss'),
      ),
    ),
)

/** What Run doctor found, worst first: the worst finding, then each check with its status, its hint and its command. */
const doctorView = HealthDef.fragment((h, report: DoctorReport) =>
  h.div
    .attr('data-doctor', '')
    .class(styles.doctor)
    .children(
      h.p
        .attr('data-doctor-worst', report.worst)
        .class(styles.worst)
        .children(report.worst === 'ok' ? 'Everything checked out.' : `Worst finding: ${report.worst}.`),
      h.ul
        .attr('data-doctor-checks', '')
        .class(styles.checks)
        .children(
          ...orderedFindings(report.findings).map(finding =>
            h.li
              .key(finding.check)
              .attr('data-doctor-check', finding.check)
              .class(styles.check)
              .children(
                h.div
                  .class(styles.checkHead)
                  .children(
                    h.span.class(styles.checkName).children(finding.check),
                    h.span.attr('data-doctor-status', finding.status).class(styles.checkStatus).children(finding.status),
                  ),
                h.p.class(styles.problem).children(finding.summary),
                finding.hint === null ? [] : h.p.class(styles.hint).children(finding.hint),
                finding.hint === null ? [] : h.div.class(styles.actions).children(copyHint(h, finding.hint)),
              ),
          ),
        ),
    ),
)

export const HealthNoDeps = HealthDef.make({
  init: $ => $.set({ entries: [], loading: true, doctor: null, notice: '', error: '', busy: false }).run(LoadHealth.make()),
  update: {
    Loaded: ($, { entries }) => $.evolve({ entries, loading: false, busy: false, error: '' }),
    LoadedDoctor: ($, { report }) => $.evolve({ doctor: report, busy: false, error: '' }),
    ClickedDismiss: ($, { key }) => $.evolve({ busy: true, notice: '', error: '' }).run(Dismiss.make({ key })),
    Dismissed: ($, { key, removed }) => $.evolve({ busy: false, notice: removed ? `Dismissed ${key}.` : `${key} was already gone.` }).run(LoadHealth.make()),
    ClickedDoctor: $ => $.evolve({ busy: true, notice: '', error: '' }).run(RunDoctor.make({})),
    // Copying never leaves the page, so it is not busy: the list stays usable while a read is in flight.
    ClickedCopyHint: ($, { text }) => $.run(CopyHint.make({ text })),
    CopiedHint: ($, { text }) => $.evolve({ notice: `Copied ${text}.`, error: '' }),
    ClickedRecheck: $ => $.evolve({ busy: true, notice: '', error: '' }).run(LoadHealth.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, loading: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'health-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === '' ? h.p.attr('id', 'health-error') : h.p.attr('id', 'health-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'health-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        model.entries.length === 0
          ? model.loading
            ? // The read is in flight: the list is unknown, so nothing claims there is no failure. Screen readers get the
              // status too, and Enter/Refresh cannot dismiss it — only the answer replaces it.
              h.div
                .attr('id', 'health-loading')
                .attr('data-health-loading', '')
                .attr('role', 'status')
                .class(styles.loading)
                .children(
                  h.span.class(styles.loadingText).children('Reading the background failures…'),
                  h.div
                    .attr('aria-hidden', 'true')
                    .class(styles.skeleton)
                    .children(h.div.class(styles.skeletonBar), h.div.class(styles.skeletonBar).class(styles.skeletonShort)),
                )
            : // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
              model.error === ''
              ? h.p
                  .attr('id', 'health-empty')
                  .class(settingsNote)
                  .children('No background failure reported: failed usage records, inbox observers and trace exports land here with what to do next.')
              : []
          : [
              // One read for the whole list: a person who fixed several causes at once does not tap each row.
              h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HealthMessage.ClickedRecheck({ key: null }) })
                  .attr('data-action', 'recheck-all')
                  .class(buttonClasses.secondarySm)
                  .children('Re-check all'),
              ),
              h.ul
                .attr('id', 'health-list')
                .class(styles.list)
                .children(...model.entries.map(row => entryRow(h, model, row))),
            ],
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HealthMessage.ClickedDoctor() })
            .attr('data-action', 'doctor')
            .class(buttonClasses.secondarySm)
            .children('Run doctor'),
        ),
        model.doctor === null ? [] : doctorView(h, model.doctor),
      ),
})

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const HealthEvents = IslandEvents

/** Health on Effect UI: its Commands read, dismiss and copy through the page's connection and the clipboard. */
export const Health = HealthNoDeps.pipe(Component.provide([LoadHealth.layer, Dismiss.layer, RunDoctor.layer, CopyHint.layer]))
