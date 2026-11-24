// The line under each finished agent turn (timeline.turn.footer), reimplementing @dshfiles/turn-summary's summary line
// (MIT, React) as a Foldkit module: "ran 3 commands (1 failed) · edited 2 files · 41s". The slot passes
// { threadId, runId }; the line comes from turns.summary.
export default api => {
  const { Schema, Effect } = api
  const Counts = Schema.Struct({ edited: Schema.Array(Schema.String), read: Schema.Array(Schema.String) })
  const Turn = Schema.Struct({ runId: Schema.String, line: Schema.String, source: Schema.String, counts: Counts })
  const Output = Schema.Struct({ turns: Schema.Array(Turn) })
  const decodeOutput = Schema.decodeUnknownOption(Output)
  const State = Schema.Struct({ turn: Schema.NullOr(Turn), error: Schema.NullOr(Schema.String) })
  const Input = Schema.Struct({ threadId: Schema.String, runId: Schema.String })
  const Message = api.defineMessageUnion({ Loaded: { turn: Schema.NullOr(Turn) }, Failed: { error: Schema.String } })

  const Load = api.Command.define('TurnSummaryLoad', {
    args: { threadId: Schema.String, runId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId, runId }) =>
      Effect.match(api.invoke('turns.summary', { threadId, runId }), {
        onSuccess: output => {
          const decoded = decodeOutput(output)
          return decoded._tag === 'Some' ? Message.Loaded({ turn: decoded.value.turns[0] ?? null }) : Message.Failed({ error: 'unexpected summary shape' })
        },
        onFailure: error => Message.Failed({ error: error?.message ?? 'summary unavailable' }),
      }),
  })

  const view = api.defineView((state, _input, h) => {
    const turn = state.turn
    if (turn === null) return h.span([h.DataAttribute('turn-summary', state.error === null ? 'empty' : 'failed')], [])
    const files = [...turn.counts.edited.map(file => `edited ${file}`), ...turn.counts.read.map(file => `read ${file}`)].join('\n')
    return h.span([h.DataAttribute('turn-summary', turn.source), ...(files === '' ? [] : [h.Title(files)])], [turn.line])
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ turn: null, error: null }, [Load({ threadId: input.threadId, runId: input.runId })]],
    update: (state, message) =>
      message._tag === 'Loaded' ? { model: { ...state, turn: message.turn, error: null } } : { model: { ...state, error: message.error } },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
