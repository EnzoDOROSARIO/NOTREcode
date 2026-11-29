// Start time and duration beside each tool row (timeline.tool.meta), reimplementing @dshfiles/tool-meta's meta line
// (MIT, React): "14:02:11 · 1.2s", or "14:02:11 · running" until the call ends. The slot passes { threadId, callId };
// every row of a thread shares one turns.timing read (cached a few seconds), and a running call reads again every 2 s
// until it ends. An Effect UI component on a page with the plugin UI API v2, the Foldkit body on an older page.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

const fresh = 3_000

/** One read of a thread's timings, shared by every row for a few seconds, and the shapes it decodes to. */
const timings = api => {
  const { Schema, Effect } = api
  const Timing = Schema.Struct({
    callId: Schema.String,
    startedAt: Schema.NullOr(Schema.Number),
    endedAt: Schema.NullOr(Schema.Number),
    durationMs: Schema.NullOr(Schema.Number),
  })
  const decodeOutput = Schema.decodeUnknownOption(Schema.Struct({ calls: Schema.Array(Timing) }))
  const reads = new Map()
  const timingsOf = threadId => {
    const known = reads.get(threadId)
    if (known !== undefined && Date.now() - known.at < fresh) return known.read
    const read = Effect.runSync(Effect.cached(api.invoke('turns.timing', { threadId, limit: 20 })))
    reads.set(threadId, { at: Date.now(), read })
    return read
  }
  /** The call's timing after `delayMs`, or `null` when the journal does not know it (yet). */
  const timingOf = (threadId, callId, delayMs) =>
    Effect.sleep(delayMs).pipe(
      Effect.andThen(Effect.suspend(() => timingsOf(threadId))),
      Effect.match({
        onSuccess: output => {
          const decoded = decodeOutput(output)
          return decoded._tag === 'Some' ? (decoded.value.calls.find(call => call.callId === callId) ?? null) : null
        },
        onFailure: () => null,
      }),
    )
  return { Timing, timingOf }
}

/** A running call reads again until it ends; one the journal does not know yet is retried a few times, then dropped. */
const readsAgain = (timing, tries) => (timing === null ? tries < 3 : timing.endedAt === null)

const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const duration = ms =>
  ms < 1000
    ? `${ms}ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`

/** What the row's meta says: the start, then the duration or that the call still runs; `null` before it started. */
const metaOf = timing =>
  timing === null || timing.startedAt === null
    ? null
    : {
        state: timing.durationMs === null ? 'running' : 'done',
        text: `${clock(timing.startedAt)} · ${timing.durationMs === null ? 'running' : duration(timing.durationMs)}`,
        title: new Date(timing.startedAt).toISOString(),
      }

const effectUi = api => {
  const { Schema, Effect } = api
  const { Timing, timingOf } = timings(api)
  const Message = api.ui.UiSchema.TaggedEnum({ Loaded: { timing: Schema.NullOr(Timing) } })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const State = Schema.Struct({ timing: Schema.NullOr(Timing), tries: Schema.Number })

  class Load extends api.ui.Command.Service()('tool-timing/Load', { args: { delayMs: Schema.Number }, success: Message }) {}
  const load = Load.toLayer(
    Effect.succeed(({ delayMs }) =>
      api.params.use(params => Effect.map(timingOf(params.threadId ?? '', params.callId ?? '', delayMs), timing => Message.Loaded({ timing }))),
    ),
  )

  const Meta = api.html.Html.component({ name: 'ToolTiming', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ timing: null, tries: 0 }).run(Load.make({ delayMs: 0 })),
    update: {
      Loaded: ($, { timing }) => {
        const tries = $.model.tries + 1
        const next = $.set({ timing, tries })
        return readsAgain(timing, tries) ? next.run(Load.make({ delayMs: 2_000 })) : next
      },
    },
    view: (h, state) => {
      const meta = metaOf(state.timing)
      if (meta === null) return h.span.attr('data-tool-timing', 'empty')
      return h.span.attr('data-tool-timing', meta.state).attr('title', meta.title).children(meta.text)
    },
  })
  return { component: Meta.pipe(api.ui.Component.provide([load])), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Timing, timingOf } = timings(api)
  const State = Schema.Struct({ timing: Schema.NullOr(Timing), tries: Schema.Number })
  const Input = Schema.Struct({ threadId: Schema.String, callId: Schema.String })
  const Message = api.defineMessageUnion({ Loaded: { timing: Schema.NullOr(Timing) } })

  const Load = api.Command.define('ToolTimingLoad', {
    args: { threadId: Schema.String, callId: Schema.String, delayMs: Schema.Number },
    messages: [Message.Loaded],
    execute: ({ threadId, callId, delayMs }) => Effect.map(timingOf(threadId, callId, delayMs), timing => Message.Loaded({ timing })),
  })

  const view = api.defineView((state, _input, h) => {
    const meta = metaOf(state.timing)
    if (meta === null) return h.span([h.DataAttribute('tool-timing', 'empty')], [])
    return h.span([h.DataAttribute('tool-timing', meta.state), h.Title(meta.title)], [meta.text])
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ timing: null, tries: 0 }, [Load({ threadId: input.threadId, callId: input.callId, delayMs: 0 })]],
    update: (state, message, input) => {
      const timing = message.timing
      const tries = state.tries + 1
      return { model: { timing, tries }, commands: readsAgain(timing, tries) ? [Load({ threadId: input.threadId, callId: input.callId, delayMs: 2_000 })] : [] }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
