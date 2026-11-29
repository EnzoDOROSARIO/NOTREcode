import { Caller, defineCliCommand, Output, render, failure } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { type Envelope, envelopesList, ReviewStatus, reviewsComment, reviewsList, type ReviewSummary } from '../contracts.ts'

/** The `reviews.list` input with writable fields, so a filter is added only when its flag was passed. */
type ReviewsListInput = { -readonly [Key in keyof typeof reviewsList.input.Type]: (typeof reviewsList.input.Type)[Key] }

/** The `envelopes.list` input with writable fields, so a thread filter is added only when its flag was passed. */
type EnvelopesListInput = { -readonly [Key in keyof typeof envelopesList.input.Type]: (typeof envelopesList.input.Type)[Key] }

/** ISO time of epoch millis, the one format these rows print. */
const isoTime = (millis: number): string => new Date(millis).toISOString()

/**
 * A table: every column as wide as its widest cell, the counts right-aligned so two rounds of different sizes compare by
 * eye, the names left so they read as words. Padding is measured over the rows printed, never a fixed width.
 */
const aligned = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>, right: ReadonlySet<number>) => {
  const columns = Math.max(header.length, ...rows.map(cells => cells.length))
  const fill = (cells: ReadonlyArray<string>) => [...cells, ...Array<string>(columns - cells.length).fill('')]
  const all = [fill(header), ...rows.map(fill)]
  const widths = Array.from({ length: columns }, (_, column) => Math.max(...all.map(cells => (cells[column] ?? '').length)))
  return all.map(cells =>
    cells
      .map((cell, column) => (right.has(column) ? cell.padStart(widths[column] ?? 0) : cell.padEnd(widths[column] ?? 0)))
      .join('\t')
      .trimEnd(),
  )
}

/** What one review row shows, in the order `reviewHeader` names. */
const summaryCells = (review: ReviewSummary) => [
  review.id,
  review.status,
  `round ${review.round}`,
  review.agent,
  `${review.files} files`,
  `${review.comments} comments`,
  isoTime(review.createdAt),
  review.threadId,
]

const reviewHeader = ['review', 'status', 'round', 'agent', 'files', 'comments', 'created', 'thread']

/**
 * What a person has to do about the reviews listed, said before the record: how many wait in the scope that was asked
 * for, and the command that reads one, integrates it or asks for more. Deciding stays with the reader; `--all` shows
 * decided reviews, which have no next step, so it carries no line.
 */
const pendingLines = (reviews: ReadonlyArray<ReviewSummary>, scope: string) => {
  const waiting = reviews.filter(review => review.status === 'pending')
  const first = waiting[0]
  if (first === undefined) return []
  return [
    [
      `${waiting.length} pending in ${scope}`,
      `\`mao review show ${first.id}\` reads it, \`mao review accept ${first.id}\` integrates it, \`mao review changes ${first.id} --text …\` asks for more.`,
    ].join('\t'),
  ]
}

const envelopeCells = (envelope: Envelope) => [
  envelope.id,
  envelope.revokedAt === null ? `until ${isoTime(envelope.expiresAt)}` : 'revoked',
  envelope.scope.operations.join(','),
  envelope.scope.paths === undefined ? 'any path' : envelope.scope.paths.join(','),
  // A cap the envelope does not carry is unknown: say so instead of printing a count that reads as a total.
  envelope.scope.maxCalls === undefined ? `${envelope.uses.length} uses (no call limit)` : `${envelope.uses.length}/${envelope.scope.maxCalls} uses`,
  envelope.runId === null ? `thread ${envelope.threadId}` : `run ${envelope.runId}`,
]

const envelopeLine = (envelope: Envelope) => envelopeCells(envelope).join('\t')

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
      const filter: ReviewsListInput = {}
      if (status !== undefined) filter.status = status
      if (flags.thread !== undefined) filter.threadId = flags.thread
      const reviews = yield* caller.invoke(reviewsList, filter)
      yield* render(
        reviews,
        reviews.length === 0
          ? out.line(status === 'pending' ? 'nothing waits for review; `mao review list --all` shows decided ones.' : 'no reviews match.')
          : Effect.forEach(
              [
                ...pendingLines(reviews, flags.thread === undefined ? 'this project' : `thread ${flags.thread}`),
                ...aligned(reviewHeader, reviews.map(summaryCells), new Set([2, 4, 5])),
              ],
              line => out.line(line),
              { discard: true },
            ),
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
      const filter: EnvelopesListInput = { active: !all }
      if (flags.thread !== undefined) filter.threadId = flags.thread
      const envelopes = yield* caller.invoke(envelopesList, filter)
      yield* render(
        envelopes,
        envelopes.length === 0
          ? out.line(all ? 'no envelopes.' : 'no active envelopes; `mao envelopes list --all` shows ended ones.')
          : Effect.forEach(envelopes, envelope => out.line(envelopeLine(envelope)), { discard: true }),
      )
    }),
})
