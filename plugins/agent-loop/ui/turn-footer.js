// The line under each finished agent turn (timeline.turn.footer), reimplementing @dshfiles/turn-summary's summary line
// (MIT, React): "ran 3 commands (1 failed) · edited 2 files · 41s". The slot passes { threadId, runId }; the line comes
// from turns.summary.
export default api => effectUi(api)

const shapes = api => {
  const { Schema } = api
  const Counts = Schema.Struct({
    commands: Schema.Number,
    searches: Schema.Number,
    otherCalls: Schema.Number,
    edited: Schema.Array(Schema.String),
    read: Schema.Array(Schema.String),
  })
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
      // A turn that called no tool has nothing to sum up: its answer is the whole turn, and a bare "4s" is noise.
      const c = turn.counts
      if (c.commands + c.edited.length + c.read.length + c.searches + c.otherCalls === 0) return h.span.attr('data-turn-summary', 'quiet')
      // Only other tool calls: the turn's "Worked for 19s · 1 tool call" fold above already says the count and the time,
      // so a counted line would repeat it. A summary model's line says what the turn did, so it stays.
      if (turn.source === 'counts' && c.commands + c.edited.length + c.read.length + c.searches === 0) return h.span.attr('data-turn-summary', 'quiet')
      const files = filesOf(turn)
      return h.span
        .attr('data-turn-summary', turn.source)
        .attr('data-tip', files === '' ? undefined : files)
        .children(turn.line)
    },
  })
  return { component: Footer.pipe(api.ui.Component.provide([load])), events: Events }
}
