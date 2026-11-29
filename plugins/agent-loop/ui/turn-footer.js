// The line under each finished agent turn (timeline.turn.footer), reimplementing @dshfiles/turn-summary's summary line
// (MIT, React): "ran 3 commands (1 failed) · edited 2 files · 41s". The slot passes { threadId, runId }; the line comes
// from turns.summary. An Effect UI component on a page with the plugin UI API v2, the Foldkit body on an older page.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

const shapes = api => {
  const { Schema } = api
  const Counts = Schema.Struct({ edited: Schema.Array(Schema.String), read: Schema.Array(Schema.String) })
  const Turn = Schema.Struct({ runId: Schema.String, line: Schema.String, source: Schema.String, counts: Counts })
  return { Turn, decodeOutput: Schema.decodeUnknownOption(Schema.Struct({ turns: Schema.Array(Turn) })) }
}

/** The files a turn touched, as the line's tooltip: one per line, `edited` first. */
const filesOf = turn => [...turn.counts.edited.map(file => `edited ${file}`), ...turn.counts.read.map(file => `read ${file}`)].join('\n')

const effectUi = api => {
  const { Schema, Effect } = api
  const { Turn, decodeOutput } = shapes(api)
  const Message = api.ui.UiSchema.TaggedEnum({ Loaded: { turn: Schema.NullOr(Turn) }, Failed: { error: Schema.String } })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const State = Schema.Struct({ turn: Schema.NullOr(Turn), error: Schema.NullOr(Schema.String) })

  class Load extends api.ui.Command.Service()('turn-summary/Load', { args: {}, success: Message }) {}
  const load = Load.toLayer(
    Effect.succeed(() =>
      api.params.use(params =>
        Effect.match(api.invoke('turns.summary', { threadId: params.threadId ?? '', runId: params.runId ?? '' }), {
          onSuccess: output => {
            const decoded = decodeOutput(output)
            return decoded._tag === 'Some' ? Message.Loaded({ turn: decoded.value.turns[0] ?? null }) : Message.Failed({ error: 'unexpected summary shape' })
          },
          onFailure: error => Message.Failed({ error: error?.message ?? 'summary unavailable' }),
        }),
      ),
    ),
  )

  const Footer = api.html.Html.component({ name: 'TurnFooter', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ turn: null, error: null }).run(Load.make()),
    update: {
      Loaded: ($, { turn }) => $.set({ turn, error: null }),
      Failed: ($, { error }) => $.evolve({ error }),
    },
    view: (h, state) => {
      const turn = state.turn
      if (turn === null) return h.span.attr('data-turn-summary', state.error === null ? 'empty' : 'failed')
      const files = filesOf(turn)
      return h.span
        .attr('data-turn-summary', turn.source)
        .attr('title', files === '' ? undefined : files)
        .children(turn.line)
    },
  })
  return { component: Footer.pipe(api.ui.Component.provide([load])), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Turn, decodeOutput } = shapes(api)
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
    const files = filesOf(turn)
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
