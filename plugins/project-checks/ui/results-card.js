// The check results card under a `checks.run` tool row (timeline.card:checks.run), reimplementing the Vitest results
// card of @dshfiles/test-runs (MIT, React) as a Foldkit module: one line per check with its status, exit code and
// duration, the test tally, and the failing tests. The slot passes { threadId, callId }; the receipt comes from
// checks.get, and "Run again" calls checks.run (a person's click, so it runs only when asked).
export default api => {
  const { Schema, Effect } = api
  const Tally = Schema.Struct({ passed: Schema.Number, failed: Schema.Number, skipped: Schema.Number, total: Schema.Number })
  const Failure = Schema.Struct({ file: Schema.String, name: Schema.String, message: Schema.String, location: Schema.NullOr(Schema.String) })
  const Result = Schema.Struct({
    checkId: Schema.String,
    label: Schema.String,
    status: Schema.Literals(['passed', 'failed', 'timed-out', 'error']),
    required: Schema.Boolean,
    exitCode: Schema.NullOr(Schema.Number),
    durationMs: Schema.Number,
    output: Schema.String,
    tests: Schema.NullOr(Schema.Struct({ tests: Tally, failures: Schema.Array(Failure) })),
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
  })
  const Input = Schema.Struct({ threadId: Schema.String, callId: Schema.String })
  const Message = api.defineMessageUnion({
    Loaded: { receipt: Receipt },
    Failed: { error: Schema.String },
    Toggled: { checkId: Schema.String },
    RanAgain: {},
  })

  const settle = (effect, what) =>
    Effect.match(effect, {
      onSuccess: output => {
        const receipt = decodeReceipt(output)
        return receipt._tag === 'Some'
          ? Message.Loaded({ receipt: receipt.value })
          : Message.Failed({ error: 'The receipt had an unexpected shape; reload the page.' })
      },
      onFailure: error => Message.Failed({ error: `${error?.message ?? `The checks could not be ${what}`}. ${error?.hint ?? 'Retry in a moment.'}` }),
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

  const seconds = ms => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)
  const glyph = { passed: '✓', failed: '✗', 'timed-out': '⏱', error: '!' }
  const tone = { passed: 'var(--mao-color-success, var(--mao-color-fg))', failed: 'var(--mao-color-danger, var(--mao-color-fg))' }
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

  const resultView = (h, state, result) => {
    const open = state.open === result.checkId
    const tests = result.tests === null ? '' : ` · tests ${result.tests.tests.passed}/${result.tests.tests.total}`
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
                ...(result.tests?.failures ?? []).map(failure =>
                  h.p(
                    [h.Style({ margin: '4px 0' })],
                    [`✗ ${failure.file} > ${failure.name}: ${failure.message}${failure.location === null ? '' : ` (${failure.location})`}`],
                  ),
                ),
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
            h.button(
              [
                h.Type('button'),
                h.Disabled(state.busy),
                h.OnClick(Message.RanAgain()),
                h.Style({ ...row, width: 'auto', border: '1px solid var(--mao-color-border)', borderRadius: '6px', padding: '0 12px' }),
              ],
              [state.busy ? 'Running…' : 'Run again'],
            ),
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

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ receipt: null, open: null, busy: false, error: null }, [Load({ threadId: input.threadId, callId: input.callId })]],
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
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
