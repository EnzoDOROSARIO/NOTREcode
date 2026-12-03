// The Clients panel ("server-clients.clients"): one row per session of this installation's server, who is behind it,
// what client it says it is, where it comes from, since when, and the calls it runs in flight with the thread each
// touches; a History tab reads the rows past sessions left. It asks server.clients on a timer and stops asking when the
// caller's token lacks @admin or this process serves no server, showing how to recover instead.
export default api => effectUi(api)

/** One in-memory query on the server per tick; the panel stops while its History tab shows. */
const pollMillis = 5_000
const historyLimit = 50
const denied = 'Add "@admin" to server.expose for this token, or run mao server clients on the server.'

/** The answer's shapes, the two calls, and what each message does: `{ state, run }`, `run` the calls to start. */
const sessionsOf = api => {
  const { Schema, Effect } = api

  const ClientIdentity = Schema.Struct({
    kind: Schema.String,
    name: Schema.optional(Schema.String),
    version: Schema.optional(Schema.String),
    host: Schema.optional(Schema.String),
    user: Schema.optional(Schema.String),
    platform: Schema.optional(Schema.String),
  })
  const Call = Schema.Struct({
    requestId: Schema.String,
    operation: Schema.String,
    kind: Schema.String,
    thread: Schema.NullOr(Schema.String),
    since: Schema.Number,
  })
  const Participant = Schema.Struct({ id: Schema.String, kind: Schema.String, installation: Schema.NullOr(Schema.String) })
  const Session = Schema.Struct({
    id: Schema.String,
    transport: Schema.String,
    participant: Participant,
    via: Schema.String,
    client: Schema.NullOr(ClientIdentity),
    remoteAddress: Schema.NullOr(Schema.String),
    remote: Schema.Boolean,
    openedAt: Schema.Number,
    lastSeenAt: Schema.Number,
    closedAt: Schema.NullOr(Schema.Number),
    calls: Schema.Number,
    inFlight: Schema.Array(Call),
    self: Schema.Boolean,
  })
  const HistorySession = Schema.Struct({
    id: Schema.String,
    transport: Schema.String,
    participant: Participant,
    via: Schema.String,
    client: Schema.NullOr(ClientIdentity),
    remoteAddress: Schema.NullOr(Schema.String),
    remote: Schema.Boolean,
    openedAt: Schema.Number,
    lastSeenAt: Schema.Number,
    closedAt: Schema.NullOr(Schema.Number),
    calls: Schema.Number,
  })
  const View = Schema.Struct({
    serving: Schema.Boolean,
    hint: Schema.NullOr(Schema.String),
    clients: Schema.Array(Session),
    remote: Schema.Number,
    activeTurns: Schema.Number,
  })
  const History = Schema.Struct({ sessions: Schema.Array(HistorySession) })
  const decodeView = Schema.decodeUnknownOption(View)
  const decodeHistory = Schema.decodeUnknownOption(History)

  const State = Schema.Struct({
    tab: Schema.Literals(['live', 'history']),
    live: Schema.NullOr(View),
    history: Schema.NullOr(Schema.Array(HistorySession)),
    error: Schema.NullOr(Schema.String),
  })

  const failureOf = error => {
    if (typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied') return denied
    const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error)
    return `${message}. Try again, or run mao server clients in a terminal on the server.`
  }

  /** One ask of server.clients, shared by the first load and each poll: the answer, or the sentence to show. */
  const askLive = () =>
    Effect.match(api.invoke('server.clients', {}), {
      onSuccess: output => {
        const view = decodeView(output)
        return view._tag === 'Some' ? { view: view.value } : { failed: 'The server answered an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ failed: failureOf(error) }),
    })

  /** One ask of server.history for the History tab: the rows past sessions left, or the sentence to show. */
  const askHistory = () =>
    Effect.match(api.invoke('server.history', { limit: historyLimit }), {
      onSuccess: output => {
        const history = decodeHistory(output)
        return history._tag === 'Some' ? { sessions: history.value.sessions } : { failed: 'The history answered an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ failed: failureOf(error) }),
    })

  const whoOf = session => session.client?.name ?? session.client?.kind ?? session.participant.id
  /** Both facts when the client named its host: the address still says where the call really comes from. */
  const whereOf = session => [session.client?.host, session.remoteAddress].filter(Boolean).join(' · ') || 'unknown address'
  const age = millis => {
    const seconds = Math.max(0, Math.round(millis / 1000))
    return seconds < 60 ? `${seconds}s ago` : seconds < 3_600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3_600)}h ago`
  }
  const when = millis => {
    const iso = new Date(millis).toISOString()
    return { iso, label: age(Date.now() - millis) }
  }
  const callsOf = session => session.inFlight.map(call => (call.thread === null ? call.operation : `${call.operation} · thread ${call.thread}`))
  const countOf = view => `${view.clients.length} connected · ${view.remote} remote · ${view.activeTurns} running`

  const started = () => ({ tab: 'live', live: null, history: null, error: null })

  const messageFields = {
    Seen: { view: View },
    HistorySeen: { sessions: Schema.Array(HistorySession) },
    Failed: { message: Schema.String },
    TabSelected: { tab: Schema.Literals(['live', 'history']) },
    Refreshed: {},
  }

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Seen':
        return {
          state: { ...state, live: message.view, error: null },
          run: message.view.serving && state.tab === 'live' ? [{ _tag: 'Poll', delayMillis: pollMillis }] : [],
        }
      case 'HistorySeen':
        return { state: { ...state, history: message.sessions, error: null }, run: [] }
      case 'Failed':
        return { state: { ...state, error: message.message }, run: [] }
      case 'TabSelected':
        if (message.tab === state.tab) return { state, run: [] }
        return {
          state: { ...state, tab: message.tab, error: null },
          run: message.tab === 'history' && state.history === null ? [{ _tag: 'History' }] : message.tab === 'live' ? [{ _tag: 'Live' }] : [],
        }
      case 'Refreshed':
        return { state: { ...state, error: null }, run: state.tab === 'history' ? [{ _tag: 'History' }] : [{ _tag: 'Live' }] }
    }
  }

  return {
    State,
    askLive,
    askHistory,
    started,
    transition,
    messageFields,
    whoOf,
    whereOf,
    when,
    callsOf,
    countOf,
  }
}

// The shared panel page (`@maocode/web-plugin/panel`) drawn with the page's tokens: this module styles inline.
const rootStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '16px',
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '880px',
  minWidth: '0',
  margin: '0 auto',
  padding: '24px',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
}
const headerStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' }
const headingStyle = { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0', flex: '1 1 320px' }
const titleStyle = { margin: '0', fontSize: '20px', fontWeight: '600', lineHeight: '1.3', color: 'var(--mao-color-fg)' }
const subtitleStyle = { margin: '0', color: 'var(--mao-color-fg-muted)', fontSize: '13px' }
const toolbarStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }
const segmentedStyle = { display: 'inline-flex', gap: '2px', padding: '2px', borderRadius: '6px', background: 'var(--mao-color-bg-muted)' }
// An inline style has no phone rule: the segmented track stays 44 px tall everywhere, the touch target.
const tabStyle = selected => ({
  minHeight: '40px',
  minWidth: '44px',
  padding: '0 12px',
  border: '0',
  borderRadius: '6px',
  background: selected ? 'var(--mao-color-bg-active)' : 'transparent',
  color: selected ? 'var(--mao-color-fg)' : 'var(--mao-color-fg-muted)',
  font: 'inherit',
  fontSize: '13px',
  fontWeight: '500',
  cursor: 'pointer',
})
const refreshStyle = {
  minHeight: '44px',
  padding: '0 12px',
  border: '1px solid var(--mao-color-border-strong)',
  borderRadius: '6px',
  background: 'var(--mao-color-bg-raised)',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
  fontSize: '13px',
  fontWeight: '500',
  cursor: 'pointer',
}
const listStyle = {
  display: 'flex',
  flexDirection: 'column',
  margin: '0',
  padding: '0',
  listStyle: 'none',
  minWidth: '0',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '8px',
  background: 'var(--mao-color-bg-raised)',
  overflow: 'hidden',
}
const rowStyle = first => ({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  minHeight: '44px',
  padding: '12px 16px',
  borderTop: first ? '0' : '1px solid var(--mao-color-border)',
  minWidth: '0',
})
const headStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '2px 12px', minWidth: '0' }
const mainStyle = { minWidth: '0', fontWeight: '500', overflowWrap: 'anywhere' }
const metaStyle = { color: 'var(--mao-color-fg-muted)', fontSize: '12px', overflowWrap: 'anywhere' }
const callsStyle = { display: 'flex', flexWrap: 'wrap', gap: '4px', minWidth: '0' }
const callStyle = { padding: '2px 6px', borderRadius: '4px', background: 'var(--mao-color-bg-muted)', color: 'var(--mao-color-fg-muted)', fontSize: '12px' }
const noticeStyle = {
  margin: '0',
  padding: '32px 24px',
  border: '1px dashed var(--mao-color-border-strong)',
  borderRadius: '8px',
  color: 'var(--mao-color-fg-muted)',
  textAlign: 'center',
  overflowWrap: 'anywhere',
}
const errorStyle = {
  margin: '0',
  padding: '10px 12px',
  borderRadius: '6px',
  background: 'var(--mao-color-danger-subtle)',
  color: 'var(--mao-color-danger-ink)',
  overflowWrap: 'anywhere',
}

/**
 * What a session row says: who it speaks for, when it opened (and whether it closed), where from, and on the live tab
 * the calls it runs. A History row carries no calls in flight, only its count.
 */
const rowOf = (session, sessions, past) => ({
  who: `${sessions.whoOf(session)}${session.participant.id === '' ? '' : ` as ${session.participant.id}`}${session.self ? ' · this session' : ''}`,
  opened: `${sessions.when(session.openedAt).label}${session.closedAt === null ? '' : ' · closed'}`,
  where: `${session.transport} · via ${session.via} · ${sessions.whereOf(session)}`,
  calls: past ? [] : sessions.callsOf(session),
})

const effectUi = api => {
  const { Schema, Effect } = api
  const sessions = sessionsOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(sessions.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({})

  class LoadLive extends api.ui.Command.Service()('server-clients/LoadLive', { args: {}, success: Message }) {}
  class LoadHistory extends api.ui.Command.Service()('server-clients/LoadHistory', { args: {}, success: Message }) {}
  class PollLive extends api.ui.Command.Service()('server-clients/PollLive', { args: { delayMillis: Schema.Number }, success: Message }) {}
  const seenOrFailed = answer => ('view' in answer ? Message.Seen({ view: answer.view }) : Message.Failed({ message: answer.failed }))
  const historyOrFailed = answer => ('sessions' in answer ? Message.HistorySeen({ sessions: answer.sessions }) : Message.Failed({ message: answer.failed }))
  const services = [
    LoadLive.toLayer(Effect.succeed(() => Effect.map(sessions.askLive(), seenOrFailed))),
    LoadHistory.toLayer(Effect.succeed(() => Effect.map(sessions.askHistory(), historyOrFailed))),
    PollLive.toLayer(Effect.succeed(({ delayMillis }) => Effect.andThen(Effect.sleep(delayMillis), Effect.map(sessions.askLive(), seenOrFailed)))),
  ]
  const commandOf = run =>
    run._tag === 'Poll' ? PollLive.make({ delayMillis: run.delayMillis }) : run._tag === 'History' ? LoadHistory.make() : LoadLive.make()
  const step = ($, message) => {
    const next = sessions.transition($.model, message)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const sessionRow = (h, session, past, index) => {
    const row = rowOf(session, sessions, past)
    return h.li
      .key(session.id)
      .attr('data-server-client', session.id)
      .attr('transport', session.transport)
      .style(rowStyle(index === 0))
      .children(
        h.div.style(headStyle).children(h.span.style(mainStyle).children(row.who), h.span.style(metaStyle).children(row.opened)),
        h.span.style(metaStyle).children(row.where),
        ...(past
          ? [h.span.style(metaStyle).children(`${session.calls} calls`)]
          : row.calls.length === 0
            ? []
            : [h.div.style(callsStyle).children(...row.calls.map(call => h.span.attr('data-call', '').style(callStyle).children(call)))]),
      )
  }

  const Panel = api.html.Html.component({ name: 'ServerClientsPanel', model: sessions.State, message: Message, events: Events }).make({
    init: $ => $.set(sessions.started()).run(LoadLive.make()),
    update: { Seen: step, HistorySeen: step, Failed: step, TabSelected: step, Refreshed: step },
    view: (h, state) => {
      const children = [
        h.header
          .attr('data-panel-header', '')
          .style(headerStyle)
          .children(
            h.div
              .style(headingStyle)
              .children(
                h.h1.style(titleStyle).children('Clients'),
                h.p.style(subtitleStyle).children('Who is connected to this installation\u2019s server, and what each one runs.'),
              ),
            h.button.attr('type', 'button').on('click', Message.Refreshed()).style(refreshStyle).children('Refresh'),
          ),
        h.div.style(toolbarStyle).children(
          h.div
            .attr('role', 'tablist')
            .attr('aria-label', 'Sessions')
            .style(segmentedStyle)
            .children(
              h.button
                .attr('type', 'button')
                .attr('role', 'tab')
                .attr('aria-selected', state.tab === 'live' ? 'true' : 'false')
                .on('click', Message.TabSelected({ tab: 'live' }))
                .style(tabStyle(state.tab === 'live'))
                .children('Live'),
              h.button
                .attr('type', 'button')
                .attr('role', 'tab')
                .attr('aria-selected', state.tab === 'history' ? 'true' : 'false')
                .on('click', Message.TabSelected({ tab: 'history' }))
                .style(tabStyle(state.tab === 'history'))
                .children('History'),
            ),
        ),
      ]
      const root = () =>
        h.div
          .attr('data-server-clients-panel', state.tab)
          .style(rootStyle)
          .children(...children)
      if (state.error !== null) {
        children.push(h.p.attr('role', 'status').attr('data-server-clients-state', 'error').style(errorStyle).children(state.error))
        return root()
      }
      if (state.tab === 'history') {
        const past = state.history
        if (past === null) children.push(h.p.attr('role', 'status').style(noticeStyle).children('Loading history…'))
        else if (past.length === 0)
          children.push(h.p.attr('role', 'status').attr('data-server-clients-state', 'empty').style(noticeStyle).children('No session recorded yet.'))
        else
          children.push(
            h.ul
              .attr('aria-label', 'Client history')
              .style(listStyle)
              .children(...past.map((session, index) => sessionRow(h, session, true, index))),
          )
        return root()
      }
      const live = state.live
      if (live === null) children.push(h.p.attr('role', 'status').style(noticeStyle).children('Loading clients…'))
      else if (!live.serving)
        children.push(
          h.p
            .attr('role', 'status')
            .attr('data-server-clients-state', 'no-server')
            .style(noticeStyle)
            .children(live.hint ?? 'No server runs in this process.'),
        )
      else {
        children.push(h.p.attr('data-server-clients-state', 'count').style(subtitleStyle).children(sessions.countOf(live)))
        children.push(
          live.clients.length === 0
            ? h.p.attr('role', 'status').attr('data-server-clients-state', 'empty').style(noticeStyle).children('Nobody is connected.')
            : h.ul
                .attr('aria-label', 'Connected clients')
                .style(listStyle)
                .children(...live.clients.map((session, index) => sessionRow(h, session, false, index))),
        )
      }
      return root()
    },
  })

  return { component: Panel.pipe(api.ui.Component.provide(services)), events: Events }
}
