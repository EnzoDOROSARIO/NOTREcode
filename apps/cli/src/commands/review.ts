import { type Envelope, envelopesList, reviewsComment, reviewsList, type ReviewStatus, type ReviewSummary } from '@maocode/reviews/contracts'
import { Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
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

const list = (options: { readonly status: ReviewStatus | undefined; readonly threadId: string | undefined; readonly all: boolean }, target: RemoteTarget) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const status = options.status ?? (options.all ? undefined : 'pending')
      const reviews = yield* caller.invoke(reviewsList, {
        ...(status === undefined ? {} : { status }),
        ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      })
      yield* render(
        reviews,
        reviews.length === 0
          ? out.line(status === 'pending' ? 'nothing waits for review; `mao review list --all` shows decided ones.' : 'no reviews match.')
          : Effect.forEach(reviews, review => out.line(summaryLine(review)), { discard: true }),
      )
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

const listEnvelopes = (options: { readonly threadId: string | undefined; readonly all: boolean }, target: RemoteTarget) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const envelopes = yield* caller.invoke(envelopesList, {
        ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
        active: !options.all,
      })
      yield* render(
        envelopes,
        envelopes.length === 0
          ? out.line(options.all ? 'no envelopes.' : 'no active envelopes; `mao envelopes list --all` shows ended ones.')
          : Effect.forEach(envelopes, envelope => out.line(envelopeLine(envelope)), { discard: true }),
      )
    }),
  )

/** The review commands and the envelope list, grouped so each module has one export. */
export const review = { list, comment }
export const envelopes = { list: listEnvelopes }
