// The Clients panel ("server-clients.clients"): one row per session of this installation's server, who is behind it,
// what client it says it is, where it comes from, since when, and the calls it runs in flight with the thread each
// touches; a History tab reads the rows past sessions left. A Foldkit module on the plugin UI API v1, like presence's
// watching chip: it asks server.clients on a timer (v1 has no stream invoke) and stops asking when the caller's token
// lacks @admin or this process serves no server, showing how to recover instead.
export default api => {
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

  /** One in-memory query on the server per tick; the panel stops while its History tab shows. */
  const pollMillis = 5_000
  const historyLimit = 50
  const denied = 'Add "@admin" to server.expose for this token, or run mao server clients on the server.'

  const State = Schema.Struct({
    tab: Schema.Literals(['live', 'history']),
    live: Schema.NullOr(View),
    history: Schema.NullOr(Schema.Array(HistorySession)),
    error: Schema.NullOr(Schema.String),
  })
  const Input = Schema.Record(Schema.String, Schema.Json)
  const Message = api.defineMessageUnion({
    Seen: { view: View },
    HistorySeen: { sessions: Schema.Array(HistorySession) },
    Failed: { message: Schema.String },
    TabSelected: { tab: Schema.Literals(['live', 'history']) },
    Refreshed: {},
  })

  const failureOf = error => {
    if (typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied') return denied
    const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error)
    return `${message}. Try again, or run mao server clients in a terminal on the server.`
  }

  /** One ask of server.clients, shared by the first load and each poll. */
  const liveAnswer = () =>
    Effect.match(api.invoke('server.clients', {}), {
      onSuccess: output => {
        const view = decodeView(output)
        return view._tag === 'Some'
          ? Message.Seen({ view: view.value })
          : Message.Failed({ message: 'The server answered an unexpected shape; reload the page.' })
      },
      onFailure: error => Message.Failed({ message: failureOf(error) }),
    })

  const LoadLive = api.Command.define('ServerClientsLoadLive', {
    args: {},
    messages: [Message.Seen, Message.Failed],
    execute: () => liveAnswer(),
  })

  const LoadHistory = api.Command.define('ServerClientsLoadHistory', {
    args: {},
    messages: [Message.HistorySeen, Message.Failed],
    execute: () =>
      Effect.match(api.invoke('server.history', { limit: historyLimit }), {
        onSuccess: output => {
          const history = decodeHistory(output)
          return history._tag === 'Some'
            ? Message.HistorySeen({ sessions: history.value.sessions })
            : Message.Failed({ message: 'The history answered an unexpected shape; reload the page.' })
        },
        onFailure: error => Message.Failed({ message: failureOf(error) }),
      }),
  })

  const PollLive = api.Command.define('ServerClientsPollLive', {
    args: { delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ delayMillis }) => Effect.andThen(Effect.sleep(delayMillis), liveAnswer()),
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

  const rootStyle = { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '0', padding: '8px 12px', color: 'var(--mao-color-fg)', font: 'inherit' }
  const headerStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }
  const tabStyle = selected => ({
    minHeight: '44px',
    minWidth: '44px',
    padding: '0 12px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '999px',
    background: selected ? 'var(--mao-color-bg-active)' : 'var(--mao-color-bg)',
    color: 'var(--mao-color-fg)',
    font: 'inherit',
    cursor: 'pointer',
  })
  const listStyle = { display: 'flex', flexDirection: 'column', margin: '0', padding: '0', listStyle: 'none', minWidth: '0' }
  const rowStyle = {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minHeight: '44px',
    padding: '8px 0',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--mao-color-border)',
    minWidth: '0',
  }
  const headStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '2px 12px', minWidth: '0' }
  const mainStyle = { minWidth: '0', overflowWrap: 'anywhere' }
  const metaStyle = { color: 'var(--mao-color-fg-muted)', fontSize: '12px', overflowWrap: 'anywhere' }
  const callsStyle = { display: 'flex', flexWrap: 'wrap', gap: '4px', minWidth: '0' }
  const callStyle = { padding: '0 6px', borderRadius: '4px', background: 'var(--mao-color-bg-muted)', color: 'var(--mao-color-fg-muted)', fontSize: '12px' }
  const noticeStyle = { margin: '0', color: 'var(--mao-color-fg-muted)', overflowWrap: 'anywhere' }

  const sessionRow = (session, h, closed) =>
    h.li(
      [h.DataAttribute('server-client', session.id), h.DataAttribute('transport', session.transport), h.Style(rowStyle)],
      [
        h.div(
          [h.Style(headStyle)],
          [
            h.span(
              [h.Style(mainStyle)],
              [`${whoOf(session)}${session.participant.id === '' ? '' : ` as ${session.participant.id}`}${session.self ? ' · this session' : ''}`],
            ),
            h.span([h.Style(metaStyle)], [`${when(session.openedAt).label}${closed ? ' · closed' : ''}`]),
          ],
        ),
        h.span([h.Style(metaStyle)], [`${session.transport} · via ${session.via} · ${whereOf(session)}`]),
        ...(closed
          ? [h.span([h.Style(metaStyle)], [`${session.calls} calls`])]
          : callsOf(session).length === 0
            ? []
            : [
                h.div(
                  [h.Style(callsStyle)],
                  callsOf(session).map(call => h.span([h.DataAttribute('call', ''), h.Style(callStyle)], [call])),
                ),
              ]),
      ],
    )

  /** The timer the panel's live tab asks on; a panel param (or a test) may tune it. */
  const intervalOf = input => (typeof input.pollMillis === 'number' ? input.pollMillis : pollMillis)

  const view = api.defineView((state, _input, h) => {
    const children = [
      h.header(
        [h.Style(headerStyle)],
        [
          h.button(
            [
              h.Type('button'),
              h.Role('tab'),
              h.AriaSelected(state.tab === 'live'),
              h.OnClick(Message.TabSelected({ tab: 'live' })),
              h.Style(tabStyle(state.tab === 'live')),
            ],
            ['Live'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Role('tab'),
              h.AriaSelected(state.tab === 'history'),
              h.OnClick(Message.TabSelected({ tab: 'history' })),
              h.Style(tabStyle(state.tab === 'history')),
            ],
            ['History'],
          ),
          h.button([h.Type('button'), h.OnClick(Message.Refreshed()), h.Style(tabStyle(false))], ['Refresh']),
        ],
      ),
    ]
    if (state.error !== null) {
      children.push(h.p([h.Role('status'), h.DataAttribute('server-clients-state', 'error'), h.Style(noticeStyle)], [state.error]))
      return h.div([h.DataAttribute('server-clients-panel', state.tab), h.Style(rootStyle)], children)
    }
    if (state.tab === 'history') {
      const sessions = state.history
      if (sessions === null) children.push(h.p([h.Role('status'), h.Style(noticeStyle)], ['Loading history…']))
      else if (sessions.length === 0)
        children.push(h.p([h.Role('status'), h.DataAttribute('server-clients-state', 'empty'), h.Style(noticeStyle)], ['No session recorded yet.']))
      else
        children.push(
          h.ul(
            [h.AriaLabel('Client history'), h.Style(listStyle)],
            sessions.map(session => sessionRow(session, h, true)),
          ),
        )
      return h.div([h.DataAttribute('server-clients-panel', state.tab), h.Style(rootStyle)], children)
    }
    const live = state.live
    if (live === null) children.push(h.p([h.Role('status'), h.Style(noticeStyle)], ['Loading clients…']))
    else if (!live.serving)
      children.push(
        h.p([h.Role('status'), h.DataAttribute('server-clients-state', 'no-server'), h.Style(noticeStyle)], [live.hint ?? 'No server runs in this process.']),
      )
    else {
      children.push(
        h.p(
          [h.DataAttribute('server-clients-state', 'count'), h.Style(metaStyle)],
          [`${live.clients.length} connected · ${live.remote} remote · ${live.activeTurns} running`],
        ),
      )
      children.push(
        live.clients.length === 0
          ? h.p([h.Role('status'), h.DataAttribute('server-clients-state', 'empty'), h.Style(noticeStyle)], ['Nobody is connected.'])
          : h.ul(
              [h.AriaLabel('Connected clients'), h.Style(listStyle)],
              live.clients.map(session => sessionRow(session, h, false)),
            ),
      )
    }
    return h.div([h.DataAttribute('server-clients-panel', state.tab), h.Style(rootStyle)], children)
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [{ tab: 'live', live: null, history: null, error: null }, [LoadLive({})]],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Seen':
          return {
            model: { ...state, live: message.view, error: null },
            commands: message.view.serving && state.tab === 'live' ? [PollLive({ delayMillis: intervalOf(input) })] : [],
          }
        case 'HistorySeen':
          return { model: { ...state, history: message.sessions, error: null }, commands: [] }
        case 'Failed':
          return { model: { ...state, error: message.message }, commands: [] }
        case 'TabSelected':
          if (message.tab === state.tab) return { model: state }
          return {
            model: { ...state, tab: message.tab, error: null },
            commands: message.tab === 'history' && state.history === null ? [LoadHistory({})] : message.tab === 'live' ? [LoadLive({})] : [],
          }
        case 'Refreshed':
          return { model: { ...state, error: null }, commands: state.tab === 'history' ? [LoadHistory({})] : [LoadLive({})] }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
