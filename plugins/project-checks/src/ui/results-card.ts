import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { inlineError } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Layer, Schema } from 'effect'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { pagePathOpeners } from '@notrecode/web-plugin/path-openers'
import { type CheckResult, CheckRun, type TestFailure, type TestFileResult, checksGet, checksRun } from '../contracts.ts'

/**
 * The check results card under a `checks.run` tool row (`timeline.card:checks.run`), reimplementing the Vitest results
 * card of `@dshfiles/test-runs` (MIT, React): the summary, one row per check with its status, exit code, test tally and
 * duration, and the check that did not pass open first — with its per-file results, each failure's expected/actual diff
 * and code excerpt, and its trimmed output tail folded inside.
 *
 * It replaces `ui/results-card.js`, a v1 module the deprecation host evaluated from the plugin's `ui/` folder. The slot
 * passes the tool call (`threadId` + `callId` through `IslandParams`), the receipt comes from `checks.get` — one read at
 * mount, and again only when a person asks for it — and every write is a person's press:
 *
 * - **Run again** asks first. The checks are the project's own commands, so a press that runs them states what it will
 *   run and waits for a second press; nothing runs on the first.
 * - **Ask to fix** posts the failure (its message, diff and excerpt) to the thread with `messages.send` and starts a turn
 *   with `agent.run`, once: it reads Asking…, then Sent, disabled, and a refused post shows its message.
 *
 * A failed check names the one command a person can run to have it again — `notre checks run --checks <id>`, on the run's
 * own thread — because a page that folded the output away must not be the end of the road.
 */

const styles = {
  card: css.class({
    marginBlock: 0.5,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    maxWidth: '100%',
    overflow: 'hidden',
  }),
  bar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }),
  summary: css.class({ flex: '1 1 12rem', minWidth: 0, fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  passed: css.class({ color: 'success-ink' }),
  failed: css.class({ color: 'danger-ink' }),
  quiet: css.class({ color: 'fg-muted' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  check: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  // The row a person presses to fold a check: 44 px on a phone (DESIGN.md, Phone 2), the whole row wide.
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingInline: 0.5,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
    _hover: { backgroundColor: 'bg-hover' },
  }),
  label: css.class({ flex: '1 1 0px', minWidth: 0, overflowWrap: 'anywhere' }),
  duration: css.class({ flex: '0 0 auto', fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingBlock: 0.5, paddingInline: 0.5 }),
  files: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }),
  file: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, fontSize: 'xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  failure: css.class({ display: 'block', marginBlock: 0.5 }),
  failureName: css.class({ color: 'danger-ink', fontWeight: 'medium', fontSize: 'sm' }),
  failureWhere: css.class({ color: 'fg-muted', fontSize: '2xs', overflowWrap: 'anywhere' }),
  // A location a plugin opens, as the timeline draws a linked path: the link colour, underlined on hover.
  location: css.class({
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    fontFamily: 'mono',
    fontSize: '2xs',
    lineHeight: 'inherit',
    textAlign: 'start',
    overflowWrap: 'anywhere',
    cursor: 'pointer',
    textUnderlineOffset: '2px',
    _hover: { textDecoration: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
  }),
  pre: css.class({
    marginBlock: 0.5,
    marginInline: 0,
    paddingBlock: 1,
    paddingInline: 1,
    maxHeight: '240px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontFamily: 'mono',
    fontSize: '2xs',
    backgroundColor: 'bg-code',
    borderRadius: 'sm',
  }),
  /** A diff and a code excerpt keep their own line breaks: a folded one is unreadable. */
  fixed: css.class({ whiteSpace: 'pre' }),
  expected: css.class({ color: 'success-ink' }),
  actual: css.class({ color: 'danger-ink' }),
  context: css.class({ color: 'fg-muted' }),
  excerptFailing: css.class({ fontWeight: 'medium' }),
  recovery: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  recoveryCommand: css.class({ fontFamily: 'mono', color: 'fg' }),
}

const glyph = { passed: '✓', failed: '✗', 'timed-out': '⏱', error: '!' } as const
const fileGlyph = { passed: '✓', failed: '✗', skipped: '↓' } as const
const diffPrefix = { expected: '- ', actual: '+ ', context: '  ' } as const
const diffClass = { expected: styles.expected, actual: styles.actual, context: styles.context } as const

/** How long something took, in the words the CLI prints: `999ms` below a second, `1.2s` above it. */
const seconds = (ms: number): string => (ms < 1000 ? `${String(ms)}ms` : `${(ms / 1000).toFixed(1)}s`)

/** The command a person can run to have one check again, on the run's own thread when it named one. */
const recoveryCommand = (input: { readonly threadId: string; readonly checkId: string }): string =>
  `notre checks run --checks ${input.checkId}${input.threadId === '' ? '' : ` --thread ${input.threadId}`}`

/** The check a person has to read first: the first one that did not pass, or none when every check passed. */
const firstFailing = (receipt: CheckRun): string | null => receipt.results.find(result => result.status !== 'passed')?.checkId ?? null

const failureIn = (receipt: CheckRun | null, checkId: string, index: number): { readonly result: CheckResult; readonly failure: TestFailure } | null => {
  const result = receipt?.results.find(candidate => candidate.checkId === checkId)
  const failure = result?.tests?.failures[index]
  return result === undefined || failure === undefined ? null : { result, failure }
}

/** What the agent reads: the failing test, its message, the diff and the excerpt, then how to prove the fix. */
const fixText = (receipt: CheckRun, result: CheckResult, failure: TestFailure): string => {
  const lines = [
    `Fix the failing test \`${failure.name}\` in \`${failure.file}\`${failure.location === null ? '' : ` (${failure.location})`}.`,
    failure.message,
  ]
  if (failure.diff.length > 0)
    lines.push('', '```diff', ...failure.diff.map(line => `${line.kind === 'expected' ? '-' : line.kind === 'actual' ? '+' : ' '} ${line.text}`), '```')
  if (failure.excerpt.length > 0) lines.push('', '```', ...failure.excerpt.map(line => `${line.failing ? '❯' : ' '} ${String(line.line)}| ${line.text}`), '```')
  lines.push('', `Then run checks_run { "checks": ["${result.checkId}"] } and confirm it passes. Receipt ${receipt.id}.`)
  return lines.join('\n')
}

/** The card's words and commands, the decisions that need no I/O: what a duration reads like, the one recovery command a
 * failed check names, and the text Ask to fix posts. */
export class ChecksCardCopy {
  static readonly seconds = seconds
  static readonly recoveryCommand = recoveryCommand
  static readonly fixText = fixText
}

export const ChecksCardMessage = UiSchema.TaggedEnum({
  /** What `checks.get` (or a rerun) answered. */
  Loaded: { receipt: CheckRun },
  /** A read or a run this page may not make, or a receipt of a shape this card does not know. */
  Failed: { message: Schema.String },
  Toggled: { checkId: Schema.String },
  /** Run again pressed: the confirm, not the run. */
  RerunAsked: {},
  RerunCancelled: {},
  RerunConfirmed: {},
  FixAsked: { checkId: Schema.String, index: Schema.Number },
  Fixed: { key: Schema.String },
  FixFailed: { key: Schema.String, message: Schema.String },
  /** A failure's location pressed: the page runs the opener a plugin declares for its file (`PathOpener`), at its line. */
  OpenedLocation: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
})

/** One receipt for the tool call this card was mounted under: `checks.get` by the slot's `threadId` and `callId`. */
export class LoadCard extends Command.Service<LoadCard>()('checks-card/Load', { args: {}, success: ChecksCardMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const threadId = params['threadId'] ?? ''
      const callId = params['callId'] ?? ''
      return () =>
        client.invoke(checksGet, { ...(threadId === '' ? {} : { threadId }), ...(callId === '' ? {} : { callId }) }).pipe(
          Effect.match({
            onSuccess: receipt => ChecksCardMessage.Loaded({ receipt }),
            onFailure: error => ChecksCardMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The project's own checks, run again: a person's second press on the confirm, so nothing runs on a stray click. */
/** Run again runs the project's own commands, so a person is asked first, in the page dialog. */
export class AskRerun extends Command.Service<AskRerun>()('checks-card/AskRerun', { args: {}, success: ChecksCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return () =>
        askPerson<typeof ChecksCardMessage.Type>(dialogs, {
          plugin: 'project-checks',
          title: 'Run the checks again?',
          body: 'Run again runs this project’s own commands, the ones it declares as its checks.',
          confirmLabel: 'Run the checks',
          tone: 'primary',
          yes: ChecksCardMessage.RerunConfirmed(),
          no: ChecksCardMessage.RerunCancelled(),
          busy: message => ChecksCardMessage.Failed({ message }),
        })
    }),
  )
}

export class RerunChecks extends Command.Service<RerunChecks>()('checks-card/Rerun', { args: {}, success: ChecksCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const threadId = params['threadId'] ?? ''
      return () =>
        client.invoke(checksRun, threadId === '' ? {} : { threadId }).pipe(
          Effect.match({
            onSuccess: receipt => ChecksCardMessage.Loaded({ receipt }),
            onFailure: error => ChecksCardMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Posts the failure to the thread and starts a turn: `{ key }` once sent, `{ key, message }` when it was not. */
export class AskToFix extends Command.Service<AskToFix>()('checks-card/AskToFix', {
  args: { key: Schema.String, text: Schema.String },
  success: ChecksCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const threadId = params['threadId'] ?? ''
      return ({ key, text }: { readonly key: string; readonly text: string }) =>
        Effect.andThen(
          client.invokeById('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text }] }),
          client.invokeById('agent.run', { threadId }),
        ).pipe(
          Effect.match({
            onSuccess: () => ChecksCardMessage.Fixed({ key }),
            onFailure: error => ChecksCardMessage.FixFailed({ key, message: describeError(error) }),
          }),
        )
    }),
  )
}

const ChecksCardModel = Schema.Struct({
  receipt: Schema.NullOr(CheckRun),
  /** The check whose body is unfolded; one at a time, so two long outputs never fight for the column. */
  open: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  /** No read has answered yet: the card says `Checks…` rather than claiming a run it has not seen. */
  loading: Schema.Boolean,
  /** Run again has been pressed once: the confirm is open and nothing has run. */
  confirming: Schema.Boolean,
  error: Schema.String,
  asking: Schema.NullOr(Schema.String),
  asked: Schema.Array(Schema.String),
})

const initial = {
  receipt: null,
  open: null,
  busy: false,
  loading: true,
  confirming: false,
  error: '',
  asking: null,
  asked: [],
} as const

/** What the header says: the summary and how long the run took, or that there is no receipt to show. */
const summaryText = (model: typeof ChecksCardModel.Type): string =>
  model.receipt === null
    ? model.loading
      ? 'Checks…'
      : 'Checks unavailable'
    : `${glyph[model.receipt.status]} ${model.receipt.summary} · ${seconds(model.receipt.durationMs)}`

const ChecksCardDef = Html.component({ name: 'ChecksCard', model: ChecksCardModel, message: ChecksCardMessage, events: IslandEvents })

/** One file's result: its glyph, path, its own tally and how long it took. */
const fileView = ChecksCardDef.fragment((h, _model: typeof ChecksCardModel.Type, file: TestFileResult) =>
  h.li
    .attr('data-file', file.file)
    .class(styles.file)
    .children(
      h.span.attr('aria-label', file.status).children(`${fileGlyph[file.status]} `),
      h.span.class(styles.label).children(`${file.file} `),
      h.span.children(`${String(file.failed)}/${String(file.tests)} `),
      h.span.children(file.durationMs === null ? '' : seconds(file.durationMs)),
    ),
)

/** The reporter's `file:line[:column]`, split into what an opener needs; null when it names no line. */
const locationParts = (location: string): { readonly path: string; readonly line: number } | null => {
  const parts = /^(.+?):(\d+)(?::\d+)?$/u.exec(location)
  return parts === null ? null : { path: parts[1] ?? '', line: Number(parts[2]) }
}

/**
 * Where a test failed, dshfiles' `LocationLink`: a press that opens the file at that line through the opener a plugin
 * declares for its path (`PathOpener`, the one a linked path in an answer runs); text while none opens it.
 */
const locationView = ChecksCardDef.fragment((h, input: { readonly location: string; readonly threadId: string }) => {
  const parts = locationParts(input.location)
  const opening = parts === null ? undefined : pagePathOpeners.opening({ path: parts.path, line: parts.line, threadId: input.threadId })
  if (parts === null || opening === undefined) return [input.location]
  return [
    h.button
      .attr('type', 'button')
      .attr('data-failure-open', parts.path)
      .attr('data-tip', opening.title)
      .attr('aria-label', `${opening.title}: ${parts.path}:${String(parts.line)}`)
      .class(styles.location)
      .on('click', () => ChecksCardMessage.OpenedLocation({ command: opening.command.replace(/^page\./u, ''), input: opening.input }))
      .children(input.location),
  ]
})

/** One failing test: where it failed, what it said, its diff, the code around it, and the one press that asks for a fix. */
const failureView = ChecksCardDef.fragment(
  (
    h,
    model: typeof ChecksCardModel.Type,
    input: { readonly receiptId: string; readonly threadId: string; readonly result: CheckResult; readonly failure: TestFailure; readonly index: number },
  ) => {
    const key = `${input.receiptId}:${input.result.checkId}:${String(input.index)}`
    const asking = model.asking === key
    const asked = model.asked.includes(key)
    return h.article
      .attr('data-failure', String(input.index))
      .class(styles.failure)
      .children(
        h.div.children(
          h.div.class(styles.failureName).children(`✗ ${input.failure.name} `),
          h.div
            .class(styles.failureWhere)
            .children(
              ...(input.failure.location === null
                ? [input.failure.file]
                : [`${input.failure.file} · `, ...locationView(h, { location: input.failure.location, threadId: input.threadId })]),
            ),
        ),
        input.failure.message === '' ? [] : h.pre.class(styles.pre).children(input.failure.message),
        input.failure.diff.length === 0
          ? []
          : h.pre
              .attr('aria-label', 'Expected and actual diff')
              .class(styles.pre, styles.fixed)
              .children(
                ...input.failure.diff.map(line =>
                  h.div.attr('data-diff', line.kind).class(diffClass[line.kind]).children(`${diffPrefix[line.kind]}${line.text}`),
                ),
              ),
        input.failure.excerpt.length === 0
          ? []
          : h.pre
              .attr('aria-label', 'Code excerpt')
              .class(styles.pre, styles.fixed)
              .children(
                ...input.failure.excerpt.map(line =>
                  h.div
                    .attr('data-excerpt', String(line.line))
                    .class(line.failing ? styles.excerptFailing : styles.quiet)
                    .children(`${line.failing ? '❯' : ' '} ${String(line.line)}| ${line.text}`),
                ),
              ),
        Button(h, {
          props: { type: 'button', disabled: asking || asked },
          onPress: ChecksCardMessage.FixAsked({ checkId: input.result.checkId, index: input.index }),
        })
          .attr('data-failure-action', 'ask')
          .class(buttonClasses.secondarySm)
          .children(asking ? 'Asking…' : asked ? 'Sent' : 'Ask to fix'),
      )
  },
)

/** One check: the row a person unfolds, and — unfolded — its files, its failures, its output and its recovery command. */
const checkView = ChecksCardDef.fragment((h, model: typeof ChecksCardModel.Type, receipt: CheckRun, result: CheckResult) => {
  const open = model.open === result.checkId
  const tests = result.tests === null ? '' : ` · tests ${String(result.tests.tests.passed)}/${String(result.tests.tests.total)}`
  const exit = result.exitCode === null || result.exitCode === 0 ? '' : ` (exit ${String(result.exitCode)})`
  const threadId = receipt.threadId ?? ''
  const files = result.tests?.byFile ?? []
  const failures = result.tests?.failures ?? []
  // A failing file is what a person reads first; a run with every file failing keeps the reporter's order.
  const ordered = [...files.filter(file => file.status === 'failed'), ...files.filter(file => file.status !== 'failed')]
  const output = result.output.trim()
  return h.li
    .attr('data-check', result.checkId)
    .attr('data-status', result.status)
    .class(styles.check)
    .children(
      Button(h, { props: { type: 'button' }, onPress: ChecksCardMessage.Toggled({ checkId: result.checkId }) })
        .attr('data-check-toggle', '')
        .attr('data-check-head', '')
        .attr('aria-expanded', open ? 'true' : 'false')
        .class(styles.row)
        .children(
          h.span
            .attr('aria-label', result.status)
            .class(result.status === 'passed' ? styles.passed : result.status === 'failed' ? styles.failed : styles.quiet)
            .children(`${glyph[result.status]} `),
          h.span.class(styles.label).children(`${result.label}${exit}${tests}`),
          h.span.class(styles.duration).children(` ${seconds(result.durationMs)}`),
        ),
      open
        ? h.div.class(styles.body).children(
            ordered.length === 0 ? [] : h.ul.class(styles.files).children(...ordered.map(file => fileView(h, model, file))),
            ...failures.map((failure, index) => failureView(h, model, { receiptId: receipt.id, threadId: receipt.threadId ?? '', result, failure, index })),
            output === '' ? [] : h.pre.attr('data-checks-output', result.checkId).class(styles.pre, styles.fixed).children(output),
            result.status === 'passed'
              ? []
              : h.p
                  .attr('data-checks-recovery', result.checkId)
                  .class(styles.recovery)
                  .children(
                    'Run it again from a terminal: ',
                    h.code.class(styles.recoveryCommand).children(recoveryCommand({ threadId, checkId: result.checkId })),
                  ),
          )
        : [],
    )
})

export const ChecksCardNoDeps = ChecksCardDef.make({
  init: $ => $.set(initial).run(LoadCard.make()),
  update: {
    OpenedLocation: ($, { command, input }) => $.evolve({}).emit(IslandEvents.RunCommand({ command, input })),
    // The check that did not pass is the one a person came to read: it opens itself, and every other row stays folded.
    Loaded: ($, { receipt }) =>
      $.evolve({
        receipt,
        open: firstFailing(receipt),
        busy: false,
        loading: false,
        confirming: false,
        error: '',
        // A new receipt's failures are new questions: a press still in flight was about the receipt it replaced.
        asking: $.model.receipt?.id === receipt.id ? $.model.asking : null,
      }),
    Failed: ($, { message }) => $.evolve({ busy: false, loading: false, confirming: false, error: message }),
    Toggled: ($, { checkId }) => $.evolve({ open: $.model.open === checkId ? null : checkId }),
    // A question, not a queue: the press states what a run means in the page dialog, and only a yes runs it.
    RerunAsked: $ => $.evolve({ confirming: true }).run(AskRerun.make()),
    RerunCancelled: $ => $.evolve({ confirming: false }),
    RerunConfirmed: $ => $.evolve({ confirming: false, busy: true, error: '' }).run(RerunChecks.make()),
    FixAsked: ($, { checkId, index }) => {
      const key = `${$.model.receipt?.id ?? ''}:${checkId}:${String(index)}`
      // A press already in flight, or one that already posted, sends nothing: the button says which it is.
      if ($.model.asking !== null || $.model.asked.includes(key)) return $.evolve({})
      const receipt = $.model.receipt
      const found = receipt === null ? null : failureIn(receipt, checkId, index)
      if (receipt === null || found === null) return $.evolve({ error: 'That failure is not in the loaded receipt; run the checks again.' })
      return $.evolve({ asking: key, error: '' }).run(AskToFix.make({ key, text: fixText(receipt, found.result, found.failure) }))
    },
    // A settlement belongs to the receipt its key names: a late answer about a replaced receipt leaves this card alone.
    Fixed: ($, { key }) =>
      $.evolve({
        asked: [...$.model.asked, key],
        asking: key === $.model.asking ? null : $.model.asking,
        error: key === $.model.asking ? '' : $.model.error,
      }),
    FixFailed: ($, { key, message }) => (key === $.model.asking ? $.evolve({ asking: null, error: message }) : $.evolve({})),
  },
  view: (h, model) => {
    const receipt = model.receipt
    return h.section
      .attr('data-project-checks', 'card')
      .attr('aria-label', 'Check results')
      .attr('aria-busy', String(model.busy))
      .class(styles.card)
      .children(
        h.div.class(styles.bar).children(
          h.strong
            .attr('data-checks-summary', '')
            .class(receipt === null ? styles.quiet : receipt.status === 'passed' ? styles.passed : styles.failed)
            .children(summaryText(model)),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ChecksCardMessage.RerunAsked() })
            .attr('data-checks-action', 'rerun')
            .class(buttonClasses.secondarySm)
            .children(model.busy ? 'Running…' : 'Run again'),
        ),
        model.error === '' ? [] : h.p.attr('data-checks-error', '').attr('role', 'alert').class(inlineError).children(model.error),
        receipt === null ? [] : h.ul.class(styles.list).children(...receipt.results.map(result => checkView(h, model, receipt, result))),
      )
  },
})

/** What the card tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ChecksCardEvents = IslandEvents

/** The card on Effect UI: its one read and its two writes run through the page's own connection. */
// Per instance: each card reads its own tool call's params (a shared layer would read the first card's for all).
export const ChecksCard = ChecksCardNoDeps.pipe(
  Component.provide([LoadCard.layer, RerunChecks.layer, AskToFix.layer, AskRerun.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: ChecksCard, events: ChecksCardEvents } satisfies IslandModule
