// The Clients panel ("server-clients.clients"): one row per session of this installation's server, who is behind it,
// what client it says it is, where it comes from, since when, and the calls it runs in flight with the thread each
// touches; a History tab reads the rows past sessions left. It asks server.clients on a timer and stops asking when the
// caller's token lacks @admin or this process serves no server, showing how to recover instead. An Effect UI component
// on a page with the plugin UI API v2, the Foldkit body on an older page; both share the asks and one transition per
// message.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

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

  /** `interval` is the body's own poll period: a panel param tunes it on a v1 page, a constant on v2. */
  const transition = (state, message, interval) => {
    switch (message._tag) {
      case 'Seen':
        return {
          state: { ...state, live: message.view, error: null },
          run: message.view.serving && state.tab === 'live' ? [{ _tag: 'Poll', delayMillis: interval }] : [],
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
    historyLimit,
  }
}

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

/** The three lines a session row carries on either host: who it speaks for, when it opened, and where from. */
const rowOf = (session, sessions, closed) => ({
  who: `${sessions.whoOf(session)}${session.participant.id === '' ? '' : ` as ${session.participant.id}`}${session.self ? ' · this session' : ''}`,
  opened: `${sessions.when(session.openedAt).label}${closed ? ' · closed' : ''}`,
  where: `${session.transport} · via ${session.via} · ${sessions.whereOf(session)}`,
  calls: sessions.callsOf(session),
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
    const next = sessions.transition($.model, message, pollMillis)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const sessionRow = (h, session, closed) => {
    const row = rowOf(session, sessions, closed)
    return h.li
      .key(session.id)
      .attr('data-server-client', session.id)
      .attr('transport', session.transport)
      .style(rowStyle)
      .children(
        h.div.style(headStyle).children(h.span.style(mainStyle).children(row.who), h.span.style(metaStyle).children(row.opened)),
        h.span.style(metaStyle).children(row.where),
        ...(closed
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
        h.header.style(headerStyle).children(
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
          h.button.attr('type', 'button').on('click', Message.Refreshed()).style(tabStyle(false)).children('Refresh'),
        ),
      ]
      const root = () =>
        h.div
          .attr('data-server-clients-panel', state.tab)
          .style(rootStyle)
          .children(...children)
      if (state.error !== null) {
        children.push(h.p.attr('role', 'status').attr('data-server-clients-state', 'error').style(noticeStyle).children(state.error))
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
              .children(...past.map(session => sessionRow(h, session, true))),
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
        children.push(h.p.attr('data-server-clients-state', 'count').style(metaStyle).children(sessions.countOf(live)))
        children.push(
          live.clients.length === 0
            ? h.p.attr('role', 'status').attr('data-server-clients-state', 'empty').style(noticeStyle).children('Nobody is connected.')
            : h.ul
                .attr('aria-label', 'Connected clients')
                .style(listStyle)
                .children(...live.clients.map(session => sessionRow(h, session, false))),
        )
      }
      return root()
    },
  })

  return { component: Panel.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const sessions = sessionsOf(api)
  const Input = Schema.Record(Schema.String, Schema.Json)
  const Message = api.defineMessageUnion(sessions.messageFields)

  const LoadLive = api.Command.define('ServerClientsLoadLive', {
    args: {},
    messages: [Message.Seen, Message.Failed],
    execute: () =>
      Effect.map(sessions.askLive(), answer => ('view' in answer ? Message.Seen({ view: answer.view }) : Message.Failed({ message: answer.failed }))),
  })

  const LoadHistory = api.Command.define('ServerClientsLoadHistory', {
    args: {},
    messages: [Message.HistorySeen, Message.Failed],
    execute: () =>
      Effect.map(sessions.askHistory(), answer =>
        'sessions' in answer ? Message.HistorySeen({ sessions: answer.sessions }) : Message.Failed({ message: answer.failed }),
      ),
  })

  const PollLive = api.Command.define('ServerClientsPollLive', {
    args: { delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ delayMillis }) =>
      Effect.andThen(
        Effect.sleep(delayMillis),
        Effect.map(sessions.askLive(), answer => ('view' in answer ? Message.Seen({ view: answer.view }) : Message.Failed({ message: answer.failed }))),
      ),
  })

  /** The timer the panel's live tab asks on; a panel param (or a test) may tune it. */
  const intervalOf = input => (typeof input.pollMillis === 'number' ? input.pollMillis : pollMillis)
  const commandOf = run => (run._tag === 'Poll' ? PollLive({ delayMillis: run.delayMillis }) : run._tag === 'History' ? LoadHistory({}) : LoadLive({}))

  const sessionRow = (session, h, closed) => {
    const row = rowOf(session, sessions, closed)
    return h.li(
      [h.DataAttribute('server-client', session.id), h.DataAttribute('transport', session.transport), h.Style(rowStyle)],
      [
        h.div([h.Style(headStyle)], [h.span([h.Style(mainStyle)], [row.who]), h.span([h.Style(metaStyle)], [row.opened])]),
        h.span([h.Style(metaStyle)], [row.where]),
        ...(closed
          ? [h.span([h.Style(metaStyle)], [`${session.calls} calls`])]
          : row.calls.length === 0
            ? []
            : [
                h.div(
                  [h.Style(callsStyle)],
                  row.calls.map(call => h.span([h.DataAttribute('call', ''), h.Style(callStyle)], [call])),
                ),
              ]),
      ],
    )
  }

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
      const past = state.history
      if (past === null) children.push(h.p([h.Role('status'), h.Style(noticeStyle)], ['Loading history…']))
      else if (past.length === 0)
        children.push(h.p([h.Role('status'), h.DataAttribute('server-clients-state', 'empty'), h.Style(noticeStyle)], ['No session recorded yet.']))
      else
        children.push(
          h.ul(
            [h.AriaLabel('Client history'), h.Style(listStyle)],
            past.map(session => sessionRow(session, h, true)),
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
      children.push(h.p([h.DataAttribute('server-clients-state', 'count'), h.Style(metaStyle)], [sessions.countOf(live)]))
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
    State: sessions.State,
    Message,
    Input,
    init: () => [sessions.started(), [LoadLive({})]],
    update: (state, message, input) => {
      const next = sessions.transition(state, message, intervalOf(input))
      return { model: next.state, commands: next.run.map(commandOf) }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
