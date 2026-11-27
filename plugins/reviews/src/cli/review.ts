import { Caller, defineCliCommand, Output, render, failure } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { type Envelope, envelopesList, ReviewStatus, reviewsComment, reviewsList, type ReviewSummary } from '../contracts.ts'

/** ISO time of epoch millis, the one format these rows print. */
const isoTime = (millis: number): string => new Date(millis).toISOString()

const summaryLine = (review: ReviewSummary) =>
  [
    review.id,
    review.status,
    `round ${review.round}`,
    review.agent,
    `${review.files} files`,
    `${review.comments} comments`,
    isoTime(review.createdAt),
    review.threadId,
  ].join('\t')

const envelopeLine = (envelope: Envelope) =>
  [
    envelope.id,
    envelope.revokedAt === null ? `until ${isoTime(envelope.expiresAt)}` : 'revoked',
    envelope.scope.operations.join(','),
    envelope.scope.paths === undefined ? 'any path' : envelope.scope.paths.join(','),
    `${envelope.uses.length}${envelope.scope.maxCalls === undefined ? '' : `/${envelope.scope.maxCalls}`} uses`,
    envelope.runId === null ? `thread ${envelope.threadId}` : `run ${envelope.runId}`,
  ].join('\t')

/**
 * `mao review list`: pending by default and `--all` for every status (the generated command would need an explicit
 * `--status` and default to all), so the defaults live in this module.
 */
export const list = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    status: Schema.optionalKey(ReviewStatus.annotate({ description: 'Only reviews in this status (default pending).' })),
    thread: Schema.optionalKey(Schema.String.annotate({ description: 'Only this thread.' })),
    all: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Every status, decided ones included.' })),
  }),
  run: ({ flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const status = flags.status ?? (flags.all === true ? undefined : 'pending')
      const reviews = yield* caller.invoke(reviewsList, {
        ...(status === undefined ? {} : { status }),
        ...(flags.thread === undefined ? {} : { threadId: flags.thread }),
      })
      yield* render(
        reviews,
        reviews.length === 0
          ? out.line(status === 'pending' ? 'nothing waits for review; `mao review list --all` shows decided ones.' : 'no reviews match.')
          : Effect.forEach(reviews, review => out.line(summaryLine(review)), { discard: true }),
      )
    }),
})

/** `file:line` (new side) or `file:line --old`: one argument the operation splits into `file` and `line`. */
export const comment = defineCliCommand({
  args: Schema.Struct({
    reviewId: Schema.String.annotate({ description: 'Review id from `mao review list`.' }),
    at: Schema.String.annotate({ description: 'The line, as path:line of the reviewed diff.' }),
    body: Schema.String.annotate({ description: 'The comment.' }),
  }),
  flags: Schema.Struct({ old: Schema.optionalKey(Schema.Boolean.annotate({ description: 'The line number is on the old side (a deleted line).' })) }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const match = /^(.+):(\d+)$/u.exec(args.at)
      if (match?.[1] === undefined || match[2] === undefined)
        return yield* failure(`${args.at} is not file:line`, 'Name the line as path:line, e.g. `src/a.ts:12` (see `mao review show`).', 'invalid_value')
      const added = yield* caller.invoke(reviewsComment, {
        reviewId: args.reviewId,
        file: match[1],
        line: Number(match[2]),
        body: args.body,
        side: flags.old === true ? 'old' : 'new',
      })
      yield* render(added, out.line(`${added.id}\t${added.file}:${added.line}\tsent with your next message or request for changes`))
    }),
})

/** `mao envelopes list`: active by default and `--all` for ended ones (the generated `active` flag defaults to all). */
export const listEnvelopes = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    thread: Schema.optionalKey(Schema.String.annotate({ description: 'Only this thread.' })),
    all: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Ended envelopes too.' })),
  }),
  run: ({ flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const all = flags.all === true
      const envelopes = yield* caller.invoke(envelopesList, {
        ...(flags.thread === undefined ? {} : { threadId: flags.thread }),
        active: !all,
      })
      yield* render(
        envelopes,
        envelopes.length === 0
          ? out.line(all ? 'no envelopes.' : 'no active envelopes; `mao envelopes list --all` shows ended ones.')
          : Effect.forEach(envelopes, envelope => out.line(envelopeLine(envelope)), { discard: true }),
      )
    }),
})
