import { Schema } from 'effect'

/**
 * A replay stopped because the recording and this run disagree. `seq` is the record involved (absent at the archive's
 * end), `path` the field that differs (`input.title`, `call`, `item`, `witness`), and `expected`/`actual` name the two
 * sides by shape or by tag, never by payload value, so a divergence is safe to show and to log (plan 3.1.2).
 */
export class TuiReplayDivergence extends Schema.TaggedError<TuiReplayDivergence>()('TuiReplayDivergence', {
  kind: Schema.Literals(['missing', 'extra', 'mismatch', 'unexpected', 'exhausted']),
  seq: Schema.optionalKey(Schema.Int),
  operation: Schema.String,
  path: Schema.String,
  expected: Schema.String,
  actual: Schema.String,
  hint: Schema.String,
}) {}

export const replayHint =
  'A replay reproduces a recording exactly: make the same action as the recording at this point, or export the session again from the build that ran it.'

export const diverged = (fields: {
  readonly kind: TuiReplayDivergence['kind']
  readonly seq?: number
  readonly operation?: string
  readonly path: string
  readonly expected: string
  readonly actual: string
}): TuiReplayDivergence => {
  const found = { kind: fields.kind, operation: fields.operation ?? 'tui', path: fields.path, expected: fields.expected, actual: fields.actual }
  return new TuiReplayDivergence(fields.seq === undefined ? { ...found, hint: replayHint } : { ...found, hint: replayHint, seq: fields.seq })
}

/**
 * A recording session that never became quiescent within the wait it was given: a unary call still in flight, or records
 * still arriving. Exporting from there would cut the archive between a message and the call it starts, so the recording
 * refuses and says how to get a whole one.
 */
export class ReplayUnsettled extends Schema.TaggedError<ReplayUnsettled>()('ReplayUnsettled', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * A defect in the replay itself, not in the recording: a decoded archive without a manifest, or a fold that cannot
 * settle. It never reaches the user as a divergence; it carries a message that says what to do next.
 */
export class ReplayDefect extends Schema.TaggedError<ReplayDefect>()('ReplayDefect', {
  message: Schema.String,
  hint: Schema.String,
}) {}
