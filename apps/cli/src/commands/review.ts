import {
  type Envelope,
  envelopesCreate,
  envelopesGet,
  envelopesList,
  envelopesRevoke,
  type Review,
  reviewsAccept,
  reviewsComment,
  reviewsGet,
  reviewsList,
  reviewsReject,
  reviewsRequestChanges,
  type ReviewStatus,
  type ReviewSummary,
} from '@maocode/reviews/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Reviews and envelopes are a runtime built-in: reads need only the core profile. */
const core = { capabilities: [] } as const

const summaryLine = (review: ReviewSummary) =>
  [
    review.id,
    review.status,
    `round ${review.round}`,
    review.agent,
    `${review.files} files`,
    `${review.comments} comments`,
    formats.isoTime(review.createdAt),
    review.threadId,
  ].join('\t')

/** The review as a reader wants it: header, summary, commands, the diff with line numbers, comments. */
const reviewText = (review: Review) => {
  const lines = [
    `review ${review.id}  ${review.status}  (${review.mode}, round ${review.round})`,
    `run ${review.runId}  thread ${review.threadId}  agent ${review.agent}`,
    '',
    review.summary.length === 0 ? '(no summary)' : review.summary,
    '',
  ]
  if (review.commands.length > 0)
    lines.push('commands:', ...review.commands.map(command => `  ${command.isTest ? 'test ' : '     '}${command.exitCode ?? '?'}\t${command.command}`), '')
  lines.push(`changes (${review.changes.source}${review.changes.truncated ? ', truncated' : ''}): ${review.changes.files.length} files`)
  for (const file of review.changes.files) {
    lines.push(`${file.status}\t${file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}\t+${file.additions} -${file.deletions}`)
    for (const hunk of file.hunks) {
      lines.push(`  ${hunk.header}`)
      for (const line of hunk.lines) {
        const marker = line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' '
        lines.push(`  ${String(line.newLine ?? '').padStart(4)} ${String(line.oldLine ?? '').padStart(4)} ${marker}${line.text}`)
      }
    }
  }
  if (review.comments.length > 0)
    lines.push(
      '',
      'comments:',
      ...review.comments.map(
        comment =>
          `  ${comment.file}:${comment.line}${comment.side === 'old' ? ' (old)' : ''}\t${comment.author}\t${comment.delivered ? 'sent' : 'pending'}\t${comment.body}`,
      ),
    )
  if (review.agentVerdict !== null) lines.push('', `reviewer ${review.agentVerdict.by}: ${review.agentVerdict.decision} — ${review.agentVerdict.summary}`)
  if (review.decidedBy !== null) lines.push('', `decided by ${review.decidedBy}${review.note === null ? '' : `: ${review.note}`}`)
  if (review.integration !== null)
    lines.push(
      `integration: ${review.integration.baseAdvanced ? 'base advanced' : 'base not moved'}${review.integration.note === null ? '' : ` — ${review.integration.note}`}`,
    )
  if (review.status === 'pending' || review.status === 'reviewing')
    lines.push('', `next: mao review accept ${review.id} [--integrate] | mao review changes ${review.id} --text … | mao review reject ${review.id}`)
  return lines.join('\n')
}

const list = (options: { readonly status: ReviewStatus | undefined; readonly threadId: string | undefined; readonly all: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const status = options.status ?? (options.all ? undefined : 'pending')
        const reviews = yield* kernel
          .invoke(reviewsList, {
            ...(status === undefined ? {} : { status }),
            ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          reviews,
          reviews.length === 0
            ? out.line(status === 'pending' ? 'nothing waits for review; `mao review list --all` shows decided ones.' : 'no reviews match.')
            : Effect.forEach(reviews, review => out.line(summaryLine(review)), { discard: true }),
        )
      }),
    core,
  )

const show = (reviewId: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const review = yield* kernel.invoke(reviewsGet, { reviewId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(review, out.line(reviewText(review)))
      }),
    core,
  )

const decided = (review: Review) =>
  `${review.id}\t${review.status}${review.integration === null ? '' : `\t${review.integration.note ?? (review.integration.baseAdvanced ? 'integrated' : '')}`}`

/** Every capability: a decision wakes the held run, which continues in this process on the plugins it pinned. */
const accept = (options: { readonly reviewId: string; readonly integrate: boolean | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const review = yield* kernel
        .invoke(reviewsAccept, { reviewId: options.reviewId, ...(options.integrate === undefined ? {} : { integrate: options.integrate }) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(review, out.line(decided(review)))
    }),
  )

const requestChanges = (options: { readonly reviewId: string; readonly text: string | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const review = yield* kernel
        .invoke(reviewsRequestChanges, { reviewId: options.reviewId, ...(options.text === undefined ? {} : { text: options.text }) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(review, out.line(decided(review)))
    }),
  )

const reject = (options: { readonly reviewId: string; readonly reason: string | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const review = yield* kernel
        .invoke(reviewsReject, { reviewId: options.reviewId, ...(options.reason === undefined ? {} : { reason: options.reason }) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(review, out.line(decided(review)))
    }),
  )

/** `file:line` (new side) or `file:line --old`. */
const comment = (options: { readonly reviewId: string; readonly at: string; readonly body: string; readonly old: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const match = /^(.+):(\d+)$/.exec(options.at)
        if (match?.[1] === undefined || match[2] === undefined)
          return yield* cliErrors.failure(
            `${options.at} is not file:line`,
            'Name the line as path:line, e.g. `src/a.ts:12` (see `mao review show`).',
            'invalid_value',
          )
        const added = yield* kernel
          .invoke(reviewsComment, { reviewId: options.reviewId, file: match[1], line: Number(match[2]), body: options.body, side: options.old ? 'old' : 'new' })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(added, out.line(`${added.id}\t${added.file}:${added.line}\tsent with your next message or request for changes`))
      }),
    core,
  )

const envelopeLine = (envelope: Envelope) =>
  [
    envelope.id,
    envelope.revokedAt === null ? `until ${formats.isoTime(envelope.expiresAt)}` : 'revoked',
    envelope.scope.operations.join(','),
    envelope.scope.paths === undefined ? 'any path' : envelope.scope.paths.join(','),
    `${envelope.uses.length}${envelope.scope.maxCalls === undefined ? '' : `/${envelope.scope.maxCalls}`} uses`,
    envelope.runId === null ? `thread ${envelope.threadId}` : `run ${envelope.runId}`,
  ].join('\t')

const createEnvelope = (options: {
  readonly threadId: string
  readonly runId: string | undefined
  readonly operations: ReadonlyArray<string>
  readonly paths: ReadonlyArray<string>
  readonly commands: ReadonlyArray<string>
  readonly maxCalls: number | undefined
  readonly budget: string | undefined
  readonly duration: string | undefined
}) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        if (options.operations.length === 0)
          return yield* cliErrors.failure(
            'an envelope needs at least one --op',
            'Pass the operations it covers, e.g. `--op fs.write --op shell.run`.',
            'missing_required',
          )
        const envelope = yield* kernel
          .invoke(envelopesCreate, {
            threadId: options.threadId,
            ...(options.runId === undefined ? {} : { runId: options.runId }),
            ...(options.duration === undefined ? {} : { maxDuration: options.duration }),
            scope: {
              operations: options.operations,
              ...(options.paths.length === 0 ? {} : { paths: options.paths }),
              ...(options.commands.length === 0 ? {} : { commands: options.commands }),
              ...(options.maxCalls === undefined ? {} : { maxCalls: options.maxCalls }),
              ...(options.budget === undefined ? {} : { budget: options.budget }),
            },
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(envelope, out.line(envelopeLine(envelope)))
      }),
    core,
  )

const showEnvelope = (envelopeId: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const envelope = yield* kernel.invoke(envelopesGet, { envelopeId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          envelope,
          Effect.andThen(
            out.line(`${envelopeLine(envelope)}\tapproved by ${envelope.approvedBy}`),
            Effect.forEach(envelope.uses, entry => out.line(`  ${formats.isoTime(entry.at)}\t${entry.operationId}\trun ${entry.runId}`), { discard: true }),
          ),
        )
      }),
    core,
  )

const listEnvelopes = (options: { readonly threadId: string | undefined; readonly all: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const envelopes = yield* kernel
          .invoke(envelopesList, { ...(options.threadId === undefined ? {} : { threadId: options.threadId }), active: !options.all })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          envelopes,
          envelopes.length === 0
            ? out.line(options.all ? 'no envelopes.' : 'no active envelopes; `mao envelopes list --all` shows ended ones.')
            : Effect.forEach(envelopes, envelope => out.line(envelopeLine(envelope)), { discard: true }),
        )
      }),
    core,
  )

const revokeEnvelope = (envelopeId: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const envelope = yield* kernel.invoke(envelopesRevoke, { envelopeId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(envelope, out.line(envelopeLine(envelope)))
      }),
    core,
  )

/** The review and envelope commands, grouped so each module has one export. */
export const review = { list, show, accept, requestChanges, reject, comment }
export const envelopes = { create: createEnvelope, show: showEnvelope, list: listEnvelopes, revoke: revokeEnvelope }
