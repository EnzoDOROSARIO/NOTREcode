// The check results card under a `checks.run` tool row (timeline.card:checks.run), reimplementing the Vitest results
// card of @dshfiles/test-runs (MIT, React): one line per check with its status, exit code and duration, the test tally,
// each file's own result, and each failure with its expected/actual diff and code excerpt. The slot passes
// { threadId, callId }; the receipt comes from checks.get, "Run again" calls checks.run (a person's click, so it runs
// only when asked), and "Ask to fix" posts the failure to the thread and starts a turn. An Effect UI component on a
// page with the plugin UI API v2, the Foldkit body on an older page; both share the shapes, the calls and the rules.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

/** The receipt's shapes, the card's state, its calls and the rule each message follows, for both bodies. */
const checksCard = api => {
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
  /** A failed call's message and hint, as every command surfaces it; a failed "Ask to fix" is never a silent success. */
  const describeFailure = (error, what) => `${error?.message ?? `The checks could not be ${what}`}. ${error?.hint ?? 'Retry in a moment.'}`

  /** A receipt read or run: `{ receipt }`, or the error the card shows. */
  const settled = (effect, what) =>
    Effect.match(effect, {
      onSuccess: output => {
        const receipt = decodeReceipt(output)
        return receipt._tag === 'Some' ? { receipt: receipt.value } : { error: 'The receipt had an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ error: describeFailure(error, what) }),
    })
  const load = (threadId, callId) => settled(api.invoke('checks.get', { threadId, callId }), 'read')
  const rerun = threadId => settled(api.invoke('checks.run', { threadId }), 'run')
  /** Posts the failure to the thread and starts a turn: `{ key }` once sent, `{ key, error }` when it was not. */
  const askToFix = (threadId, key, text) =>
    Effect.match(Effect.andThen(api.invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text }] }), api.invoke('agent.run', { threadId })), {
      onSuccess: () => ({ key }),
      onFailure: error => ({ key, error: describeFailure(error, 'sent') }),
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

  const failureIn = (receipt, checkId, index) => {
    const result = receipt?.results.find(candidate => candidate.checkId === checkId)
    const failure = result?.tests?.failures?.[index]
    return result === undefined || failure === undefined ? null : { result, failure }
  }

  const initial = { receipt: null, open: null, busy: false, error: null, asking: null, asked: [] }

  /**
   * What one message does to the card, and the call it starts, if any: `{ state, run }` with `run` one of `Rerun`,
   * `AskToFix` (its key and text) or nothing. Both bodies follow it, so a rule lives once.
   */
  const transition = (state, message) => {
    switch (message._tag) {
      case 'Loaded':
        return { state: { ...state, receipt: message.receipt, busy: false, error: null } }
      case 'Failed':
        return { state: { ...state, busy: false, error: message.error } }
      case 'Toggled':
        return { state: { ...state, open: state.open === message.checkId ? null : message.checkId } }
      case 'RanAgain':
        return state.busy ? { state } : { state: { ...state, busy: true, error: null }, run: { _tag: 'Rerun' } }
      case 'AskedToFix': {
        const key = `${message.checkId}:${message.index}`
        if (state.asking !== null || state.asked.includes(key)) return { state }
        const found = failureIn(state.receipt, message.checkId, message.index)
        if (state.receipt === null || found === null) return { state: { ...state, error: 'That failure is not in the loaded receipt; run the checks again.' } }
        return { state: { ...state, asking: key, error: null }, run: { _tag: 'AskToFix', key, text: fixText(state.receipt, found.result, found.failure) } }
      }
      case 'Asked':
        return { state: { ...state, asking: null, asked: [...state.asked, message.key], error: null } }
      case 'AskFailed':
        return { state: { ...state, asking: null, error: message.error } }
    }
  }

  return { Receipt, State, initial, load, rerun, askToFix, transition }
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
const cardStyle = {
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

/** The card's messages, the same set on both hosts. */
const messageFields = (Schema, Receipt) => ({
  Loaded: { receipt: Receipt },
  Failed: { error: Schema.String },
  Toggled: { checkId: Schema.String },
  RanAgain: {},
  AskedToFix: { checkId: Schema.String, index: Schema.Number },
  Asked: { key: Schema.String },
  AskFailed: { key: Schema.String, error: Schema.String },
})

const effectUi = api => {
  const { Schema, Effect } = api
  const { Receipt, State, initial, load, rerun, askToFix, transition } = checksCard(api)
  const Message = api.ui.UiSchema.TaggedEnum(messageFields(Schema, Receipt))
  const Events = api.ui.UiSchema.TaggedEnum({})
  const loaded = result => ('error' in result ? Message.Failed({ error: result.error }) : Message.Loaded({ receipt: result.receipt }))

  class Load extends api.ui.Command.Service()('checks-card/Load', { args: {}, success: Message }) {}
  class Rerun extends api.ui.Command.Service()('checks-card/Rerun', { args: {}, success: Message }) {}
  class AskToFix extends api.ui.Command.Service()('checks-card/AskToFix', { args: { key: Schema.String, text: Schema.String }, success: Message }) {}
  const services = [
    Load.toLayer(Effect.succeed(() => api.params.use(params => Effect.map(load(params.threadId ?? '', params.callId ?? ''), loaded)))),
    Rerun.toLayer(Effect.succeed(() => api.params.use(params => Effect.map(rerun(params.threadId ?? ''), loaded)))),
    AskToFix.toLayer(
      Effect.succeed(({ key, text }) =>
        api.params.use(params =>
          Effect.map(askToFix(params.threadId ?? '', key, text), sent =>
            'error' in sent ? Message.AskFailed({ key: sent.key, error: sent.error }) : Message.Asked({ key: sent.key }),
          ),
        ),
      ),
    ),
  ]

  /** One rule for every message (`transition`), and the Command its call becomes. */
  const step = ($, message) => {
    const next = transition($.model, message)
    const set = $.set(next.state)
    if (next.run === undefined) return set
    return next.run._tag === 'Rerun' ? set.run(Rerun.make()) : set.run(AskToFix.make({ key: next.run.key, text: next.run.text }))
  }

  const filesView = (h, result) => {
    const files = result.tests?.byFile ?? []
    if (files.length === 0) return []
    const ordered = [...files.filter(file => file.status === 'failed'), ...files.filter(file => file.status !== 'failed')]
    return [
      h.ul.style({ listStyle: 'none', margin: '4px 0', padding: '0' }).children(
        ...ordered.map(file =>
          h.li
            .key(file.file)
            .attr('data-file', file.file)
            .style({ ...row, minHeight: '32px', fontSize: '13px' })
            .children(
              h.span
                .attr('aria-label', file.status)
                .style({ color: file.status === 'failed' ? tone.failed : muted.color })
                .children(fileGlyph[file.status]),
              h.span.style({ flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' }).children(file.file),
              h.span.style(muted).children(`${file.failed}/${file.tests}`),
              ...(file.durationMs === null ? [] : [h.span.style(muted).children(seconds(file.durationMs))]),
            ),
        ),
      ),
    ]
  }

  const failureView = (h, state, result, failure, index) => {
    const key = `${result.checkId}:${index}`
    const asking = state.asking === key
    const asked = state.asked.includes(key)
    const diff = failure.diff ?? []
    const excerpt = failure.excerpt ?? []
    return h.article
      .key(key)
      .attr('data-failure', String(index))
      .style({ margin: '8px 0', display: 'block' })
      .children(
        h.header
          .style({ display: 'block' })
          .children(
            h.span.style({ color: tone.failed, fontWeight: '600' }).children(`✗ ${failure.name}`),
            h.div.style(muted).children(`${failure.file}${failure.location === null ? '' : ` · ${failure.location}`}`),
          ),
        ...(failure.message === '' ? [] : [h.pre.style(pre).children(failure.message)]),
        ...(diff.length === 0
          ? []
          : [
              h.pre
                .style(fixed)
                .attr('aria-label', 'Expected and actual diff')
                .children(
                  ...diff.map(line =>
                    h.div.attr('data-diff', line.kind).style({ color: diffTone[line.kind], display: 'block' }).children(`${diffPrefix[line.kind]}${line.text}`),
                  ),
                ),
            ]),
        ...(excerpt.length === 0
          ? []
          : [
              h.pre
                .style(fixed)
                .attr('aria-label', 'Code excerpt')
                .children(
                  ...excerpt.map(line =>
                    h.div
                      .attr('data-excerpt', String(line.line))
                      .style({ display: 'block', fontWeight: line.failing ? '600' : '400' })
                      .children(`${line.failing ? '❯' : ' '} ${line.line}| ${line.text}`),
                  ),
                ),
            ]),
        h.button
          .attr('type', 'button')
          .disabled(asking || asked)
          .on('click', Message.AskedToFix({ checkId: result.checkId, index }))
          .style({ ...action, margin: '4px 0' })
          .children(asking ? 'Asking…' : asked ? 'Sent' : 'Ask to fix'),
      )
  }

  const resultView = (h, state, result) => {
    const open = state.open === result.checkId
    const tests = result.tests === null ? '' : ` · tests ${result.tests.tests.passed}/${result.tests.tests.total}`
    const failures = result.tests?.failures ?? []
    return h.li
      .key(result.checkId)
      .attr('data-check', result.checkId)
      .attr('data-status', result.status)
      .children(
        h.button
          .attr('type', 'button')
          .attr('aria-expanded', open ? 'true' : 'false')
          .on('click', Message.Toggled({ checkId: result.checkId }))
          .style(row)
          .children(
            h.span
              .attr('aria-label', result.status)
              .style({ color: tone[result.status] ?? tone.failed })
              .children(glyph[result.status]),
            h.span
              .style({ flex: '1' })
              .children(`${result.label}${result.exitCode === null || result.exitCode === 0 ? '' : ` (exit ${result.exitCode})`}${tests}`),
            h.span.style(muted).children(seconds(result.durationMs)),
          ),
        ...(open
          ? [
              h.div.children(
                ...filesView(h, result),
                ...failures.map((failure, index) => failureView(h, state, result, failure, index)),
                ...(result.output === '' ? [] : [h.pre.style(pre).children(result.output)]),
              ),
            ]
          : []),
      )
  }

  const View = api.html.Html.component({ name: 'ChecksCard', model: State, message: Message, events: Events }).make({
    init: $ => $.set(initial).run(Load.make()),
    update: {
      Loaded: step,
      Failed: step,
      Toggled: step,
      RanAgain: step,
      AskedToFix: step,
      Asked: step,
      AskFailed: step,
    },
    view: (h, state) => {
      const receipt = state.receipt
      return h.section
        .attr('data-project-checks', 'card')
        .attr('aria-label', 'Check results')
        .style(cardStyle)
        .children(
          h.div.style({ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }).children(
            h.strong
              .style({ flex: '1', color: receipt === null ? 'inherit' : tone[receipt.status] })
              .children(
                receipt === null
                  ? state.error === null
                    ? 'Checks…'
                    : 'Checks unavailable'
                  : `${glyph[receipt.status]} ${receipt.summary} · ${seconds(receipt.durationMs)}`,
              ),
            h.button
              .attr('type', 'button')
              .disabled(state.busy)
              .on('click', Message.RanAgain())
              .style(action)
              .children(state.busy ? 'Running…' : 'Run again'),
          ),
          ...(state.error === null ? [] : [h.p.attr('role', 'alert').children(state.error)]),
          ...(receipt === null
            ? []
            : [h.ul.style({ listStyle: 'none', margin: '0', padding: '0' }).children(...receipt.results.map(result => resultView(h, state, result)))]),
        )
    },
  })
  return { component: View.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Receipt, State, initial, load, rerun, askToFix, transition } = checksCard(api)
  const Input = Schema.Struct({ threadId: Schema.String, callId: Schema.String })
  const Message = api.defineMessageUnion(messageFields(Schema, Receipt))
  const loaded = result => ('error' in result ? Message.Failed({ error: result.error }) : Message.Loaded({ receipt: result.receipt }))

  const Load = api.Command.define('ChecksLoad', {
    args: { threadId: Schema.String, callId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId, callId }) => Effect.map(load(threadId, callId), loaded),
  })
  const Rerun = api.Command.define('ChecksRerun', {
    args: { threadId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId }) => Effect.map(rerun(threadId), loaded),
  })
  const AskToFix = api.Command.define('ChecksAskToFix', {
    args: { threadId: Schema.String, key: Schema.String, text: Schema.String },
    messages: [Message.Asked, Message.AskFailed],
    execute: ({ threadId, key, text }) =>
      Effect.map(askToFix(threadId, key, text), sent =>
        'error' in sent ? Message.AskFailed({ key: sent.key, error: sent.error }) : Message.Asked({ key: sent.key }),
      ),
  })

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
      [h.DataAttribute('project-checks', 'card'), h.AriaLabel('Check results'), h.Style(cardStyle)],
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

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [initial, [Load({ threadId: input.threadId, callId: input.callId })]],
    update: (state, message, input) => {
      const next = transition(state, message)
      if (next.run === undefined) return { model: next.state }
      return {
        model: next.state,
        commands: [
          next.run._tag === 'Rerun' ? Rerun({ threadId: input.threadId }) : AskToFix({ threadId: input.threadId, key: next.run.key, text: next.run.text }),
        ],
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
