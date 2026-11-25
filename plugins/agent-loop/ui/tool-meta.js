// Start time and duration beside each tool row (timeline.tool.meta), reimplementing @dshfiles/tool-meta's meta line
// (MIT, React) as a Foldkit module: "14:02:11 · 1.2s", or "14:02:11 · running" until the call ends. The slot passes
// { threadId, callId }; every row of a thread shares one turns.timing read (cached a few seconds), and a running call
// reads again every 2 s until it ends.
export default api => {
  const { Schema, Effect } = api
  const Timing = Schema.Struct({
    callId: Schema.String,
    startedAt: Schema.NullOr(Schema.Number),
    endedAt: Schema.NullOr(Schema.Number),
    durationMs: Schema.NullOr(Schema.Number),
  })
  const Output = Schema.Struct({ calls: Schema.Array(Timing) })
  const decodeOutput = Schema.decodeUnknownOption(Output)
  const State = Schema.Struct({ timing: Schema.NullOr(Timing), tries: Schema.Number })
  const Input = Schema.Struct({ threadId: Schema.String, callId: Schema.String })
  const Message = api.defineMessageUnion({ Loaded: { timing: Schema.NullOr(Timing) } })

  const fresh = 3_000
  const reads = new Map()
  const timingsOf = threadId => {
    const known = reads.get(threadId)
    if (known !== undefined && Date.now() - known.at < fresh) return known.read
    const read = Effect.runSync(Effect.cached(api.invoke('turns.timing', { threadId, limit: 20 })))
    reads.set(threadId, { at: Date.now(), read })
    return read
  }

  const Load = api.Command.define('ToolTimingLoad', {
    args: { threadId: Schema.String, callId: Schema.String, delayMs: Schema.Number },
    messages: [Message.Loaded],
    execute: ({ threadId, callId, delayMs }) =>
      Effect.sleep(delayMs).pipe(
        Effect.andThen(Effect.suspend(() => timingsOf(threadId))),
        Effect.match({
          onSuccess: output => {
            const decoded = decodeOutput(output)
            return Message.Loaded({ timing: decoded._tag === 'Some' ? (decoded.value.calls.find(call => call.callId === callId) ?? null) : null })
          },
          onFailure: () => Message.Loaded({ timing: null }),
        }),
      ),
  })

  const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const duration = ms =>
    ms < 1000
      ? `${ms}ms`
      : ms < 60_000
        ? `${(ms / 1000).toFixed(1)}s`
        : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`

  const view = api.defineView((state, _input, h) => {
    const timing = state.timing
    if (timing === null || timing.startedAt === null) return h.span([h.DataAttribute('tool-timing', 'empty')], [])
    const text = `${clock(timing.startedAt)} · ${timing.durationMs === null ? 'running' : duration(timing.durationMs)}`
    return h.span([h.DataAttribute('tool-timing', timing.durationMs === null ? 'running' : 'done'), h.Title(new Date(timing.startedAt).toISOString())], [text])
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ timing: null, tries: 0 }, [Load({ threadId: input.threadId, callId: input.callId, delayMs: 0 })]],
    update: (state, message, input) => {
      const timing = message.timing
      const tries = state.tries + 1
      // A running call reads again until it ends; one the journal does not know yet is retried a few times, then dropped.
      const again = timing === null ? tries < 3 : timing.endedAt === null
      return { model: { timing, tries }, commands: again ? [Load({ threadId: input.threadId, callId: input.callId, delayMs: 2_000 })] : [] }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
