// How long each tool call took, beside its row (timeline.tool.meta), reimplementing @dshfiles/tool-meta's meta line
// (MIT, React): "1.2s", or "running" until the call ends; the time of day is the timestamps plugin's, beside it, and the
// start is this label's tooltip. The slot passes { threadId, callId, status };
// every row of a thread shares one turns.timing read (cached a few seconds), and a running call reads again every 2 s
// until it ends. A reread never takes the read it already saw, and a row the timeline says ended (status done or failed)
// shows no cached "running": that read predates the end, so it reads again at once.
export default api => effectUi(api)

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
  /** The shared read, unless it is stale or not newer than `newerThan` (the read this row saw last). */
  const timingsOf = (threadId, newerThan) => {
    const known = reads.get(threadId)
    if (known !== undefined && known.at > newerThan && Date.now() - known.at < fresh) return known
    const read = { at: Math.max(Date.now(), newerThan + 1), read: Effect.runSync(Effect.cached(api.invoke('turns.timing', { threadId, limit: 20 }))) }
    reads.set(threadId, read)
    return read
  }
  /** The call's timing after `delayMs` and when that read was made; the timing is `null` when the journal does not know it (yet). */
  const timingOf = (threadId, callId, delayMs, newerThan) =>
    Effect.sleep(delayMs).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          const shared = timingsOf(threadId, newerThan)
          return Effect.match(shared.read, {
            onSuccess: output => {
              const decoded = decodeOutput(output)
              return { readAt: shared.at, timing: decoded._tag === 'Some' ? (decoded.value.calls.find(call => call.callId === callId) ?? null) : null }
            },
            onFailure: () => ({ readAt: shared.at, timing: null }),
          })
        }),
      ),
    )
  return { Timing, timingOf }
}

/** A running call reads again until it ends; one the journal does not know yet is retried a few times, then dropped. */
const readsAgain = (timing, tries) => (timing === null ? tries < 3 : timing.endedAt === null)

/** The timeline says the call ended but the read does not have its end yet: the read is older than the end. */
const behind = (timing, settled) => settled && (timing === null || timing.endedAt === null)

const duration = ms =>
  ms < 1000
    ? `${ms}ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`

/** What the row's meta says: the duration, or that the call still runs; `null` before it started. */
const metaOf = (timing, settled) =>
  timing === null || timing.startedAt === null || behind(timing, settled)
    ? null
    : {
        state: timing.durationMs === null ? 'running' : 'done',
        text: timing.durationMs === null ? 'running' : duration(timing.durationMs),
        title: new Date(timing.startedAt).toISOString(),
      }

const effectUi = api => {
  const { Schema, Effect } = api
  const { Timing, timingOf } = timings(api)
  const Message = api.ui.UiSchema.TaggedEnum({ Loaded: { timing: Schema.NullOr(Timing), readAt: Schema.Number, settled: Schema.Boolean } })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const State = Schema.Struct({ timing: Schema.NullOr(Timing), tries: Schema.Number, settled: Schema.Boolean })

  class Load extends api.ui.Command.Service()('tool-timing/Load', { args: { delayMs: Schema.Number, newerThan: Schema.Number }, success: Message }) {}
  const load = Load.toLayer(
    Effect.succeed(({ delayMs, newerThan }) =>
      api.params.use(params =>
        Effect.map(timingOf(params.threadId ?? '', params.callId ?? '', delayMs, newerThan), ({ timing, readAt }) =>
          Message.Loaded({ timing, readAt, settled: params.status === 'done' || params.status === 'failed' }),
        ),
      ),
    ),
  )

  const Meta = api.html.Html.component({ name: 'ToolTiming', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ timing: null, tries: 0, settled: false }).run(Load.make({ delayMs: 0, newerThan: 0 })),
    update: {
      Loaded: ($, { timing, readAt, settled }) => {
        const tries = $.model.tries + 1
        const next = $.set({ timing, tries, settled })
        // A read behind the timeline is retried at once, then briefly while the journal catches up.
        if (behind(timing, settled)) return tries < 6 ? next.run(Load.make({ delayMs: tries === 1 ? 0 : 500, newerThan: readAt })) : next
        return readsAgain(timing, tries) ? next.run(Load.make({ delayMs: 2_000, newerThan: readAt })) : next
      },
    },
    view: (h, state) => {
      const meta = metaOf(state.timing, state.settled)
      if (meta === null) return h.span.attr('data-tool-timing', 'empty')
      return h.span.attr('data-tool-timing', meta.state).attr('data-tip', meta.title).children(meta.text)
    },
  })
  return { component: Meta.pipe(api.ui.Component.provide([load])), events: Events }
}
