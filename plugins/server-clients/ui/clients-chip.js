// "2 remote clients · 1 turn running" in the status bar: who else is connected to this installation's server right now
// (another browser, a `mao` on another machine) and how many agent turns it runs. A process that serves no server, or a
// caller whose token lacks @admin, renders nothing (a denial is not an error in the status bar) and stops asking;
// otherwise it asks server.clients on a timer. A press opens, above the bar, who is connected, from where, and what each
// one runs, with Open on a call that belongs to a thread and a way to the Clients panel and its history.
export default api => effectUi(api)

/** How often the chip asks while a session could connect: one in-memory query on the server, no per-call cost. */
const pollMillis = 3_000
/** Any failure but a denial: asking again slowly beats going quiet on a server that was restarting. */
const retryMillis = 15_000

/** The answer's shapes, the one call, and what each message does: `{ state, run }`, `run` the timer to start. */
const clientsOf = api => {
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
  const Session = Schema.Struct({
    id: Schema.String,
    transport: Schema.String,
    participant: Schema.Struct({ id: Schema.String, kind: Schema.String, installation: Schema.NullOr(Schema.String) }),
    via: Schema.String,
    client: Schema.NullOr(ClientIdentity),
    remoteAddress: Schema.NullOr(Schema.String),
    remote: Schema.Boolean,
    openedAt: Schema.Number,
    lastSeenAt: Schema.Number,
    calls: Schema.Number,
    inFlight: Schema.Array(Call),
    self: Schema.Boolean,
  })
  const View = Schema.Struct({
    serving: Schema.Boolean,
    hint: Schema.NullOr(Schema.String),
    clients: Schema.Array(Session),
    remote: Schema.Number,
    activeTurns: Schema.Number,
  })
  const decodeView = Schema.decodeUnknownOption(View)

  const State = Schema.Struct({
    view: Schema.NullOr(View),
    /** This process serves no server, or the caller's token is not @admin: hidden for good, no timer running. */
    blocked: Schema.Boolean,
    open: Schema.Boolean,
  })

  /** A token the page never had @admin for: no point asking again. */
  const isDenied = error => typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied'

  /** One ask of `server.clients`: the answer, or whether the token was refused. */
  const ask = () =>
    Effect.match(api.invoke('server.clients', {}), {
      onSuccess: output => {
        const view = decodeView(output)
        return view._tag === 'Some' ? { view: view.value } : { denied: false }
      },
      onFailure: error => ({ denied: isDenied(error) }),
    })

  const whoOf = session => session.client?.name ?? session.client?.kind ?? session.participant.id
  const whereOf = session => session.client?.host ?? session.remoteAddress ?? 'unknown address'
  const sinceOf = session => {
    const seconds = Math.max(0, Math.round((Date.now() - session.openedAt) / 1000))
    return seconds < 60 ? `${seconds}s ago` : seconds < 3_600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3_600)}h ago`
  }
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
  const countOf = view =>
    [
      view.remote > 0 ? plural(view.remote, 'remote client', 'remote clients') : '',
      view.activeTurns > 0 ? `${plural(view.activeTurns, 'turn', 'turns')} running` : '',
    ]
      .filter(Boolean)
      .join(' · ')
  const namesOf = view => view.clients.map(session => `${whoOf(session)} on ${whereOf(session)}`).join(', ')

  const started = () => ({ view: null, blocked: false, open: false })

  const messageFields = {
    Seen: { view: View },
    Failed: { denied: Schema.Boolean },
    Toggled: {},
    Closed: {},
    /** Open a call's thread, or the Clients panel: the island's one upward event, the shell opens the panel. */
    Opened: { kind: Schema.String, threadId: Schema.String },
  }

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Seen': {
        // Nothing remote and nothing running is not news in the status bar: the chip hides and keeps asking.
        const visible = message.view.serving && (message.view.remote > 0 || message.view.activeTurns > 0)
        const blocked = !message.view.serving
        return {
          state: { view: visible ? message.view : null, blocked, open: blocked ? false : state.open },
          run: blocked ? [] : [{ delayMillis: pollMillis }],
        }
      }
      case 'Failed':
        return message.denied
          ? { state: { ...state, view: null, blocked: true, open: false }, run: [] }
          : { state: { ...state, view: null, open: false }, run: [{ delayMillis: retryMillis }] }
      case 'Toggled':
        return { state: { ...state, open: !state.open }, run: [] }
      case 'Closed':
      case 'Opened':
        return { state: { ...state, open: false }, run: [] }
    }
  }

  return { State, ask, started, transition, messageFields, whoOf, whereOf, sinceOf, countOf, namesOf }
}

// DSH's quiet status segment: 20 px, a hover fill only; the status row lifts it to 44 px wherever the pointer is a finger.
const chipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  height: '20px',
  padding: '0 4px',
  border: '0',
  borderRadius: 'var(--mao-radius-sm, 4px)',
  background: 'transparent',
  color: 'var(--mao-color-fg-muted)',
  font: 'inherit',
  fontSize: '12px',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
}
// Above the chip, opaque: the status bar is the window's bottom edge, so a list below it would be off screen.
const listStyle = {
  position: 'absolute',
  zIndex: '30',
  left: '0',
  bottom: 'calc(100% + 6px)',
  boxSizing: 'border-box',
  width: 'min(360px, calc(100vw - 16px))',
  maxHeight: 'min(480px, 60vh)',
  overflow: 'auto',
  margin: '0',
  padding: '8px',
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: 'var(--mao-radius-lg, 10px)',
  background: 'var(--mao-color-bg-raised)',
  color: 'var(--mao-color-fg)',
  boxShadow: 'var(--mao-elevation-popover)',
  fontSize: '13px',
}
const headStyle = { margin: '0', padding: '2px 4px', color: 'var(--mao-color-fg-muted)', fontSize: '12px', fontWeight: '600' }
const rowsStyle = { listStyle: 'none', margin: '0', padding: '0', display: 'flex', flexDirection: 'column', gap: '4px' }
const rowStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  padding: '6px 8px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: 'var(--mao-radius-md, 6px)',
  background: 'var(--mao-color-bg)',
}
const metaStyle = { color: 'var(--mao-color-fg-muted)', fontSize: '12px', overflowWrap: 'anywhere' }
const callStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '12px', overflowWrap: 'anywhere' }
const actionStyle = {
  flex: 'none',
  minHeight: '28px',
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: 'var(--mao-radius-md, 6px)',
  background: 'var(--mao-color-bg)',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
  fontSize: '12px',
  cursor: 'pointer',
}

/** The three lines a session row shows: who it speaks for, where it comes from and what it runs. */
const rowOf = (session, clients) => ({
  who: [
    [clients.whoOf(session), session.participant.id === '' ? '' : `as ${session.participant.id}`].filter(Boolean).join(' '),
    session.self ? ' · this page' : '',
  ].join(''),
  where: [clients.whereOf(session), session.remote ? 'remote' : 'this machine', session.via, `connected ${clients.sinceOf(session)}`].join(' · '),
  calls: session.inFlight,
})

const effectUi = api => {
  const { Schema, Effect } = api
  const clients = clientsOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(clients.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({ OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) } })

  /** One timer, one ask: the status bar passes the chip no input, so it keeps its own period. */
  class Poll extends api.ui.Command.Service()('server-clients/Poll', { args: { delayMillis: Schema.Number }, success: Message }) {}
  const services = [
    Poll.toLayer(
      Effect.succeed(({ delayMillis }) =>
        Effect.andThen(
          Effect.sleep(delayMillis),
          Effect.map(clients.ask(), answer => ('view' in answer ? Message.Seen({ view: answer.view }) : Message.Failed({ denied: answer.denied }))),
        ),
      ),
    ),
  ]
  const step = ($, message) => {
    const next = clients.transition($.model, message)
    return $.set(next.state).run(...next.run.map(run => Poll.make({ delayMillis: run.delayMillis })))
  }

  const Chip = api.html.Html.component({ name: 'ServerClientsChip', model: clients.State, message: Message, events: Events }).make({
    init: $ => {
      const state = clients.started()
      return $.set(state).run(Poll.make({ delayMillis: 0 }))
    },
    update: {
      Seen: step,
      Failed: step,
      Toggled: step,
      Closed: step,
      Opened: ($, message) =>
        step($, message).emit(Events.OpenPanel({ kind: message.kind, params: message.threadId === '' ? {} : { threadId: message.threadId } })),
    },
    view: (h, state) => {
      if (state.blocked) return h.span.attr('data-server-clients', 'hidden').attr('role', 'status')
      if (state.view === null) return h.span.attr('data-server-clients', 'hidden')
      const count = clients.countOf(state.view)
      const names = clients.namesOf(state.view)
      const call = item =>
        h.li
          .key(item.requestId)
          .attr('data-call', item.requestId)
          .style(callStyle)
          .children(
            h.span.children(item.thread === null ? item.operation : `${item.operation} · thread ${item.thread}`),
            ...(item.thread === null
              ? []
              : [
                  h.button
                    .attr('type', 'button')
                    .attr('data-open-thread', item.thread)
                    .attr('aria-label', `Open thread ${item.thread}`)
                    .on('click', Message.Opened({ kind: 'thread', threadId: item.thread }))
                    .style(actionStyle)
                    .children('Open'),
                ]),
          )
      return h.div
        .attr('data-server-clients', 'chip')
        .style({ position: 'relative', display: 'inline-flex' })
        .on('keydown', ({ key }) => (key === 'Escape' && state.open ? Message.Closed() : undefined))
        .children(
          h.button
            .attr('type', 'button')
            .attr('aria-expanded', state.open ? 'true' : 'false')
            .attr('aria-label', `Connected to this server: ${count}`)
            .attr('title', names === '' ? count : names)
            .on('click', Message.Toggled())
            .style(chipStyle)
            .children(h.span.children(count)),
          ...(state.open
            ? [
                h.div
                  .attr('role', 'dialog')
                  .attr('aria-label', 'Connected clients')
                  .attr('data-server-clients-list', '')
                  .style(listStyle)
                  .children(
                    h.p.style(headStyle).children(`Connected to this server · ${count}`),
                    h.ul
                      .attr('aria-label', 'Connected clients')
                      .style(rowsStyle)
                      .children(
                        ...state.view.clients.map(session => {
                          const row = rowOf(session, clients)
                          return h.li
                            .key(session.id)
                            .attr('data-server-client', session.id)
                            .attr('data-kind', session.transport)
                            .style(rowStyle)
                            .children(
                              h.span.children(row.who),
                              h.span.style(metaStyle).children(row.where),
                              ...(row.calls.length === 0 ? [] : [h.ul.style(rowsStyle).children(...row.calls.map(call))]),
                            )
                        }),
                      ),
                    h.button
                      .attr('type', 'button')
                      .attr('data-open-clients-panel', '')
                      .on('click', Message.Opened({ kind: 'server-clients.clients', threadId: '' }))
                      .style({ ...actionStyle, alignSelf: 'flex-start' })
                      .children('Open the Clients panel and its history'),
                  ),
              ]
            : []),
        )
    },
  })

  return { component: Chip.pipe(api.ui.Component.provide(services)), events: Events }
}
