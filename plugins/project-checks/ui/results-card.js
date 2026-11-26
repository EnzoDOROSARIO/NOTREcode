// The check results card under a `checks.run` tool row (timeline.card:checks.run), reimplementing the Vitest results
// card of @dshfiles/test-runs (MIT, React) as a Foldkit module: one line per check with its status, exit code and
// duration, the test tally, each file's own result, and each failure with its expected/actual diff and code excerpt.
// The slot passes { threadId, callId }; the receipt comes from checks.get, "Run again" calls checks.run (a person's
// click, so it runs only when asked), and "Ask to fix" posts the failure to the thread and starts a turn.
export default api => {
  const { Schema, Effect } = api
  const Tally = Schema.Struct({ passed: Schema.Number, failed: Schema.Number, skipped: Schema.Number, total: Schema.Number })
  const DiffLine = Schema.Struct({ kind: Schema.Literals(['expected', 'actual', 'context']), text: Schema.String })
  const ExcerptLine = Schema.Struct({ line: Schema.Number, text: Schema.String, failing: Schema.Boolean })
  const Failure = Schema.Struct({
    file: Schema.String,
    name: Schema.String,
    message: Schema.String,
    location: Schema.NullOr(Schema.String),
    diff: Schema.optionalKey(Schema.Array(DiffLine)),
    excerpt: Schema.optionalKey(Schema.Array(ExcerptLine)),
  })
  const FileResult = Schema.Struct({
    file: Schema.String,
    status: Schema.Literals(['passed', 'failed', 'skipped']),
    tests: Schema.Number,
    failed: Schema.Number,
    skipped: Schema.Number,
    durationMs: Schema.NullOr(Schema.Number),
  })
  const Result = Schema.Struct({
    checkId: Schema.String,
    label: Schema.String,
    status: Schema.Literals(['passed', 'failed', 'timed-out', 'error']),
    required: Schema.Boolean,
    exitCode: Schema.NullOr(Schema.Number),
    durationMs: Schema.Number,
    output: Schema.String,
    tests: Schema.NullOr(Schema.Struct({ tests: Tally, failures: Schema.Array(Failure), byFile: Schema.optionalKey(Schema.Array(FileResult)) })),
  })
  const Receipt = Schema.Struct({
    id: Schema.String,
    status: Schema.Literals(['passed', 'failed']),
    summary: Schema.String,
    durationMs: Schema.Number,
    results: Schema.Array(Result),
  })
  const decodeReceipt = Schema.decodeUnknownOption(Receipt)
  const State = Schema.Struct({
    receipt: Schema.NullOr(Receipt),
    open: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    asking: Schema.NullOr(Schema.String),
    asked: Schema.Array(Schema.String),
  })
  const Input = Schema.Struct({ threadId: Schema.String, callId: Schema.String })
  const Message = api.defineMessageUnion({
    Loaded: { receipt: Receipt },
    Failed: { error: Schema.String },
    Toggled: { checkId: Schema.String },
    RanAgain: {},
    AskedToFix: { checkId: Schema.String, index: Schema.Number },
    Asked: { key: Schema.String },
    AskFailed: { key: Schema.String, error: Schema.String },
  })

  /** A failed call's message and hint, as every command surfaces it; a failed "Ask to fix" is never a silent success. */
  const describeFailure = (error, what) => `${error?.message ?? `The checks could not be ${what}`}. ${error?.hint ?? 'Retry in a moment.'}`

  const settle = (effect, what) =>
    Effect.match(effect, {
      onSuccess: output => {
        const receipt = decodeReceipt(output)
        return receipt._tag === 'Some'
          ? Message.Loaded({ receipt: receipt.value })
          : Message.Failed({ error: 'The receipt had an unexpected shape; reload the page.' })
      },
      onFailure: error => Message.Failed({ error: describeFailure(error, what) }),
    })

  const Load = api.Command.define('ChecksLoad', {
    args: { threadId: Schema.String, callId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId, callId }) => settle(api.invoke('checks.get', { threadId, callId }), 'read'),
  })
  const Rerun = api.Command.define('ChecksRerun', {
    args: { threadId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId }) => settle(api.invoke('checks.run', { threadId }), 'run'),
  })
  const AskToFix = api.Command.define('ChecksAskToFix', {
    args: { threadId: Schema.String, key: Schema.String, text: Schema.String },
    messages: [Message.Asked, Message.AskFailed],
    execute: ({ threadId, key, text }) =>
      Effect.match(Effect.andThen(api.invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text }] }), api.invoke('agent.run', { threadId })), {
        onSuccess: () => Message.Asked({ key }),
        onFailure: error => Message.AskFailed({ key, error: describeFailure(error, 'sent') }),
      }),
  })

  /** What the agent reads: the failing test, its message, the diff and the excerpt, then how to prove the fix. */
  const fixText = (receipt, result, failure) => {
    const lines = [
      `Fix the failing test \`${failure.name}\` in \`${failure.file}\`${failure.location === null ? '' : ` (${failure.location})`}.`,
      failure.message,
    ]
    const diff = failure.diff ?? []
    if (diff.length > 0)
      lines.push('', '```diff', ...diff.map(line => `${line.kind === 'expected' ? '-' : line.kind === 'actual' ? '+' : ' '} ${line.text}`), '```')
    const excerpt = failure.excerpt ?? []
    if (excerpt.length > 0) lines.push('', '```', ...excerpt.map(line => `${line.failing ? '❯' : ' '} ${line.line}| ${line.text}`), '```')
    lines.push('', `Then run checks_run { "checks": ["${result.checkId}"] } and confirm it passes. Receipt ${receipt.id}.`)
    return lines.join('\n')
  }

  const seconds = ms => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)
  const glyph = { passed: '✓', failed: '✗', 'timed-out': '⏱', error: '!' }
  const tone = { passed: 'var(--mao-color-success, var(--mao-color-fg))', failed: 'var(--mao-color-danger, var(--mao-color-fg))' }
  const fileGlyph = { passed: '✓', failed: '✗', skipped: '↓' }
  const diffTone = {
    expected: 'var(--mao-color-success, var(--mao-color-fg))',
    actual: 'var(--mao-color-danger, var(--mao-color-fg))',
    context: 'var(--mao-color-fg-muted)',
  }
  const diffPrefix = { expected: '- ', actual: '+ ', context: '  ' }
  const card = {
    margin: '4px 0 8px',
    padding: '8px 12px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '8px',
    background: 'var(--mao-color-bg)',
    color: 'var(--mao-color-fg)',
    maxWidth: '100%',
    overflow: 'hidden',
  }
  const row = {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    width: '100%',
    minHeight: '44px',
    padding: '0 4px',
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  }
  const action = { ...row, width: 'auto', border: '1px solid var(--mao-color-border)', borderRadius: '6px', padding: '0 12px' }
  const muted = { color: 'var(--mao-color-fg-muted)' }
  const pre = {
    margin: '4px 0',
    padding: '8px',
    maxHeight: '240px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontSize: '12px',
    background: 'var(--mao-color-bg-subtle, transparent)',
  }
  const fixed = { ...pre, whiteSpace: 'pre' }

  const filesView = (h, result) => {
    const files = result.tests?.byFile ?? []
    if (files.length === 0) return null
    const ordered = [...files.filter(file => file.status === 'failed'), ...files.filter(file => file.status !== 'failed')]
    return h.ul(
      [h.Style({ listStyle: 'none', margin: '4px 0', padding: '0' })],
      ordered.map(file =>
        h.li(
          [h.DataAttribute('file', file.file), h.Style({ ...row, minHeight: '32px', fontSize: '13px' })],
          [
            h.span([h.AriaLabel(file.status), h.Style({ color: file.status === 'failed' ? tone.failed : muted.color })], [fileGlyph[file.status]]),
            h.span([h.Style({ flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' })], [file.file]),
            h.span([h.Style(muted)], [`${file.failed}/${file.tests}`]),
            file.durationMs === null ? null : h.span([h.Style(muted)], [seconds(file.durationMs)]),
          ],
        ),
      ),
    )
  }

  const failureView = (h, state, result, failure, index) => {
    const key = `${result.checkId}:${index}`
    const asking = state.asking === key
    const asked = state.asked.includes(key)
    const diff = failure.diff ?? []
    const excerpt = failure.excerpt ?? []
    return h.article(
      [h.DataAttribute('failure', String(index)), h.Style({ margin: '8px 0', display: 'block' })],
      [
        h.header(
          [h.Style({ display: 'block' })],
          [
            h.span([h.Style({ color: tone.failed, fontWeight: '600' })], [`✗ ${failure.name}`]),
            h.div([h.Style(muted)], [`${failure.file}${failure.location === null ? '' : ` · ${failure.location}`}`]),
          ],
        ),
        failure.message === '' ? null : h.pre([h.Style(pre)], [failure.message]),
        diff.length === 0
          ? null
          : h.pre(
              [h.Style(fixed), h.AriaLabel('Expected and actual diff')],
              diff.map(line =>
                h.div(
                  [h.DataAttribute('diff', line.kind), h.Style({ color: diffTone[line.kind], display: 'block' })],
                  [`${diffPrefix[line.kind]}${line.text}`],
                ),
              ),
            ),
        excerpt.length === 0
          ? null
          : h.pre(
              [h.Style(fixed), h.AriaLabel('Code excerpt')],
              excerpt.map(line =>
                h.div(
                  [h.DataAttribute('excerpt', String(line.line)), h.Style({ display: 'block', fontWeight: line.failing ? '600' : '400' })],
                  [`${line.failing ? '❯' : ' '} ${line.line}| ${line.text}`],
                ),
              ),
            ),
        h.button(
          [
            h.Type('button'),
            h.Disabled(asking || asked),
            h.OnClick(Message.AskedToFix({ checkId: result.checkId, index })),
            h.Style({ ...action, margin: '4px 0' }),
          ],
          [asking ? 'Asking…' : asked ? 'Sent' : 'Ask to fix'],
        ),
      ],
    )
  }

  const resultView = (h, state, result) => {
    const open = state.open === result.checkId
    const tests = result.tests === null ? '' : ` · tests ${result.tests.tests.passed}/${result.tests.tests.total}`
    const failures = result.tests?.failures ?? []
    return h.li(
      [h.DataAttribute('check', result.checkId), h.DataAttribute('status', result.status)],
      [
        h.button(
          [h.Type('button'), h.AriaExpanded(open), h.OnClick(Message.Toggled({ checkId: result.checkId })), h.Style(row)],
          [
            h.span([h.AriaLabel(result.status), h.Style({ color: tone[result.status] ?? tone.failed })], [glyph[result.status]]),
            h.span(
              [h.Style({ flex: '1' })],
              [`${result.label}${result.exitCode === null || result.exitCode === 0 ? '' : ` (exit ${result.exitCode})`}${tests}`],
            ),
            h.span([h.Style(muted)], [seconds(result.durationMs)]),
          ],
        ),
        open
          ? h.div(
              [],
              [
                filesView(h, result),
                ...failures.map((failure, index) => failureView(h, state, result, failure, index)),
                result.output === '' ? null : h.pre([h.Style(pre)], [result.output]),
              ],
            )
          : null,
      ],
    )
  }

  const view = api.defineView((state, _input, h) => {
    const receipt = state.receipt
    return h.section(
      [h.DataAttribute('project-checks', 'card'), h.AriaLabel('Check results'), h.Style(card)],
      [
        h.div(
          [h.Style({ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' })],
          [
            h.strong(
              [h.Style({ flex: '1', color: receipt === null ? 'inherit' : tone[receipt.status] })],
              [
                receipt === null
                  ? state.error === null
                    ? 'Checks…'
                    : 'Checks unavailable'
                  : `${glyph[receipt.status]} ${receipt.summary} · ${seconds(receipt.durationMs)}`,
              ],
            ),
            h.button([h.Type('button'), h.Disabled(state.busy), h.OnClick(Message.RanAgain()), h.Style(action)], [state.busy ? 'Running…' : 'Run again']),
          ],
        ),
        state.error === null ? null : h.p([h.Role('alert')], [state.error]),
        receipt === null
          ? null
          : h.ul(
              [h.Style({ listStyle: 'none', margin: '0', padding: '0' })],
              receipt.results.map(result => resultView(h, state, result)),
            ),
      ],
    )
  })

  const failureIn = (receipt, checkId, index) => {
    const result = receipt?.results.find(candidate => candidate.checkId === checkId)
    const failure = result?.tests?.failures?.[index]
    return result === undefined || failure === undefined ? null : { result, failure }
  }

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [
      { receipt: null, open: null, busy: false, error: null, asking: null, asked: [] },
      [Load({ threadId: input.threadId, callId: input.callId })],
    ],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Loaded':
          return { model: { ...state, receipt: message.receipt, busy: false, error: null } }
        case 'Failed':
          return { model: { ...state, busy: false, error: message.error } }
        case 'Toggled':
          return { model: { ...state, open: state.open === message.checkId ? null : message.checkId } }
        case 'RanAgain':
          return state.busy ? { model: state } : { model: { ...state, busy: true, error: null }, commands: [Rerun({ threadId: input.threadId })] }
        case 'AskedToFix': {
          const key = `${message.checkId}:${message.index}`
          if (state.asking !== null || state.asked.includes(key)) return { model: state }
          const found = failureIn(state.receipt, message.checkId, message.index)
          if (state.receipt === null || found === null)
            return { model: { ...state, error: 'That failure is not in the loaded receipt; run the checks again.' } }
          return {
            model: { ...state, asking: key, error: null },
            commands: [AskToFix({ threadId: input.threadId, key, text: fixText(state.receipt, found.result, found.failure) })],
          }
        }
        case 'Asked':
          return { model: { ...state, asking: null, asked: [...state.asked, message.key], error: null } }
        case 'AskFailed':
          return { model: { ...state, asking: null, error: message.error } }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
