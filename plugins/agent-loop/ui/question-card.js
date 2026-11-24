// The ask-the-user card under a `questions.ask` tool row (timeline.card:questions.ask), reimplementing the question
// composer of @dshfiles/user-questions and the sandboxed preview of @dshfiles/html-render (MIT, React) as a Foldkit
// module: the question, its options as toggles, an optional typed answer, Submit and Skip, and the preview HTML in a
// sandboxed frame (scripts allowed, no same origin, no network). The slot passes { threadId, callId }.
export default api => {
  const { Schema, Effect } = api
  const Option = Schema.Struct({ label: Schema.String, description: Schema.optionalKey(Schema.String) })
  const Question = Schema.Struct({
    id: Schema.String,
    question: Schema.String,
    options: Schema.Array(Option),
    multiSelect: Schema.Boolean,
    allowCustom: Schema.Boolean,
    preview: Schema.NullOr(Schema.String),
    status: Schema.Literals(['pending', 'answered', 'skipped', 'expired']),
    answer: Schema.NullOr(Schema.Struct({ selected: Schema.Array(Schema.String), custom: Schema.NullOr(Schema.String) })),
  })
  const decodeQuestion = Schema.decodeUnknownOption(Question)
  const State = Schema.Struct({
    question: Schema.NullOr(Question),
    selected: Schema.Array(Schema.String),
    custom: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const Input = Schema.Struct({ threadId: Schema.String, callId: Schema.String })
  const Message = api.defineMessageUnion({
    Loaded: { question: Question },
    Failed: { error: Schema.String },
    Toggled: { label: Schema.String },
    Typed: { text: Schema.String },
    Submitted: {},
    Skipped: {},
  })

  const settle = (effect, what) =>
    Effect.match(effect, {
      onSuccess: output => {
        const question = decodeQuestion(output)
        return question._tag === 'Some'
          ? Message.Loaded({ question: question.value })
          : Message.Failed({ error: 'The question had an unexpected shape; reload the page.' })
      },
      onFailure: error => Message.Failed({ error: `${error?.message ?? `The question could not be ${what}`}. ${error?.hint ?? 'Retry in a moment.'}` }),
    })
  const Load = api.Command.define('QuestionLoad', {
    args: { threadId: Schema.String, callId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId, callId }) => settle(api.invoke('questions.get', { threadId, callId }), 'read'),
  })
  const Answer = api.Command.define('QuestionAnswer', {
    args: { id: Schema.String, selected: Schema.Array(Schema.String), custom: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ id, selected, custom }) =>
      settle(api.invoke('questions.answer', { id, selected, ...(custom.trim() === '' ? {} : { custom: custom.trim() }) }), 'answered'),
  })

  // The preview may run scripts, but only in an opaque origin with no network: it cannot reach the page, the kernel or the web.
  const previewDocument = html =>
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">${html}`

  const box = {
    margin: '4px 0 8px',
    padding: '12px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '8px',
    background: 'var(--mao-color-bg)',
    color: 'var(--mao-color-fg)',
  }
  const choice = pressed => ({
    display: 'block',
    width: '100%',
    minHeight: '44px',
    margin: '4px 0',
    padding: '8px 12px',
    textAlign: 'left',
    font: 'inherit',
    color: 'inherit',
    cursor: 'pointer',
    borderRadius: '6px',
    border: `1px solid ${pressed ? 'var(--mao-color-accent, var(--mao-color-fg))' : 'var(--mao-color-border)'}`,
    background: pressed ? 'var(--mao-color-bg-subtle, transparent)' : 'transparent',
  })
  const action = {
    minHeight: '44px',
    minWidth: '44px',
    padding: '0 16px',
    font: 'inherit',
    borderRadius: '6px',
    border: '1px solid var(--mao-color-border)',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
  }

  const answered = question => {
    if (question.status === 'pending') return null
    if (question.status !== 'answered') return question.status === 'skipped' ? 'Skipped' : 'Expired without an answer'
    const parts = [...(question.answer?.selected ?? []), ...(question.answer?.custom ? [`“${question.answer.custom}”`] : [])]
    return `Answered: ${parts.join(', ')}`
  }

  const view = api.defineView((state, _input, h) => {
    const question = state.question
    if (question === null)
      return h.section([h.DataAttribute('question', 'loading'), h.Style(box)], [state.error === null ? 'Question…' : h.p([h.Role('alert')], [state.error])])
    const done = answered(question)
    return h.section(
      [h.DataAttribute('question', question.status), h.AriaLabel('Question from the agent'), h.Style(box)],
      [
        h.p([h.Style({ margin: '0 0 8px', fontWeight: '600', whiteSpace: 'pre-wrap' })], [question.question]),
        question.preview === null
          ? null
          : h.iframe(
              [
                h.Title('Preview'),
                h.Sandbox('allow-scripts'),
                h.Srcdoc(previewDocument(question.preview)),
                h.Style({ width: '100%', height: '320px', border: '1px solid var(--mao-color-border)', borderRadius: '6px', background: 'white' }),
              ],
              [],
            ),
        done !== null
          ? h.p([h.DataAttribute('answer', '')], [done])
          : h.div(
              [h.Role(question.multiSelect ? 'group' : 'radiogroup'), h.AriaLabel('Choices')],
              [
                ...question.options.map(option =>
                  h.button(
                    [
                      h.Type('button'),
                      h.AriaPressed(state.selected.includes(option.label)),
                      h.OnClick(Message.Toggled({ label: option.label })),
                      h.Style(choice(state.selected.includes(option.label))),
                    ],
                    [
                      h.strong([], [option.label]),
                      option.description === undefined
                        ? null
                        : h.span([h.Style({ display: 'block', color: 'var(--mao-color-fg-muted)' })], [option.description]),
                    ],
                  ),
                ),
                question.allowCustom
                  ? h.textarea(
                      [
                        h.AriaLabel('Your answer'),
                        h.Placeholder(question.options.length === 0 ? 'Your answer' : 'Or type your own answer'),
                        h.Value(state.custom),
                        h.Rows(2),
                        h.OnInput(text => Message.Typed({ text })),
                        h.Style({ width: '100%', minHeight: '44px', marginTop: '4px', font: 'inherit', boxSizing: 'border-box' }),
                      ],
                      [],
                    )
                  : null,
                h.div(
                  [h.Style({ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' })],
                  [
                    h.button(
                      [
                        h.Type('button'),
                        h.Disabled(state.busy || (state.selected.length === 0 && state.custom.trim() === '')),
                        h.OnClick(Message.Submitted()),
                        h.Style(action),
                      ],
                      [state.busy ? 'Sending…' : 'Answer'],
                    ),
                    h.button([h.Type('button'), h.Disabled(state.busy), h.OnClick(Message.Skipped()), h.Style(action)], ['Skip']),
                  ],
                ),
              ],
            ),
        state.error === null || question === null ? null : h.p([h.Role('alert')], [state.error]),
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ question: null, selected: [], custom: '', busy: false, error: null }, [Load({ threadId: input.threadId, callId: input.callId })]],
    update: (state, message) => {
      switch (message._tag) {
        case 'Loaded':
          return { model: { ...state, question: message.question, busy: false, error: null } }
        case 'Failed':
          return { model: { ...state, busy: false, error: message.error } }
        case 'Toggled': {
          const on = state.selected.includes(message.label)
          const multi = state.question?.multiSelect === true
          const selected = on ? state.selected.filter(label => label !== message.label) : multi ? [...state.selected, message.label] : [message.label]
          return { model: { ...state, selected } }
        }
        case 'Typed':
          return { model: { ...state, custom: message.text } }
        case 'Submitted':
        case 'Skipped': {
          if (state.question === null || state.busy) return { model: state }
          const skip = message._tag === 'Skipped'
          return {
            model: { ...state, busy: true, error: null },
            commands: [Answer({ id: state.question.id, selected: skip ? [] : state.selected, custom: skip ? '' : state.custom })],
          }
        }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
