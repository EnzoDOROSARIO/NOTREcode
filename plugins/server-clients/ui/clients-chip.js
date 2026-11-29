// "2 remote · 1 running" in the status bar: who else is on this installation's server right now and how many agent
// turns run. A process that serves no server, or a caller whose token lacks @admin, renders nothing (a denial is not an
// error in the status bar) and stops asking; otherwise it asks server.clients on a timer and lists the sessions on
// click, so a phone reads the same answer the Clients panel shows. An Effect UI component on a page with the plugin UI
// API v2, the Foldkit body on an older page; both share the ask, the timer and one transition per message.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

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
  const callsOf = session => session.inFlight.map(call => (call.thread === null ? call.operation : `${call.operation} · thread ${call.thread}`))
  const countOf = view => `${view.remote} remote · ${view.activeTurns} running`
  const namesOf = view => view.clients.map(session => `${whoOf(session)} on ${whereOf(session)}`).join(', ')

  const started = () => ({ view: null, blocked: false, open: false })

  const messageFields = { Seen: { view: View }, Failed: { denied: Schema.Boolean }, Toggled: {} }

  /** `interval` is the body's own poll period: the layout tunes it on a v1 page, a panel param cannot reach the chip. */
  const transition = (state, message, interval) => {
    switch (message._tag) {
      case 'Seen': {
        // Nothing remote and nothing running is not news in the status bar: the chip hides and keeps asking.
        const visible = message.view.serving && (message.view.remote > 0 || message.view.activeTurns > 0)
        const blocked = !message.view.serving
        return {
          state: { view: visible ? message.view : null, blocked, open: blocked ? false : state.open },
          run: blocked ? [] : [{ delayMillis: interval }],
        }
      }
      case 'Failed':
        return message.denied
          ? { state: { ...state, view: null, blocked: true, open: false }, run: [] }
          : { state: { ...state, view: null, open: false }, run: [{ delayMillis: retryMillis }] }
      case 'Toggled':
        return { state: { ...state, open: !state.open }, run: [] }
    }
  }

  return { State, ask, started, transition, messageFields, whoOf, whereOf, sinceOf, callsOf, countOf, namesOf }
}

const chipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  minHeight: '44px',
  minWidth: '44px',
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '999px',
  background: 'var(--mao-color-bg)',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
}
const listStyle = {
  position: 'absolute',
  zIndex: '10',
  right: '0',
  marginTop: '4px',
  width: 'min(360px, 92vw)',
  maxHeight: '60vh',
  overflow: 'auto',
  padding: '8px 12px',
  listStyle: 'none',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '8px',
  background: 'var(--mao-color-bg-raised)',
  color: 'var(--mao-color-fg)',
}
const rowStyle = { display: 'flex', flexDirection: 'column', gap: '2px', minHeight: '44px', justifyContent: 'center', paddingBlock: '4px' }
const metaStyle = { color: 'var(--mao-color-fg-muted)', fontSize: '12px', overflowWrap: 'anywhere' }

/** The three lines a session row shows on either host: who it speaks for, where it comes from and what it runs. */
const rowOf = (session, clients) => ({
  who: [
    [clients.whoOf(session), session.participant.id === '' ? '' : `as ${session.participant.id}`].filter(Boolean).join(' '),
    session.self ? ' · this session' : '',
  ].join(''),
  where: [clients.whereOf(session), session.via, clients.sinceOf(session)].join(' · '),
  calls: clients.callsOf(session),
})

const effectUi = api => {
  const { Schema, Effect } = api
  const clients = clientsOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(clients.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({})

  /** One timer, one ask: a v2 page has no view input, so the chip keeps its own period. */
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
    const next = clients.transition($.model, message, pollMillis)
    return $.set(next.state).run(...next.run.map(run => Poll.make({ delayMillis: run.delayMillis })))
  }

  const Chip = api.html.Html.component({ name: 'ServerClientsChip', model: clients.State, message: Message, events: Events }).make({
    init: $ => {
      const state = clients.started()
      return $.set(state).run(Poll.make({ delayMillis: 0 }))
    },
    update: { Seen: step, Failed: step, Toggled: step },
    view: (h, state) => {
      if (state.blocked) return h.span.attr('data-server-clients', 'hidden').attr('role', 'status')
      if (state.view === null) return h.span.attr('data-server-clients', 'hidden')
      const count = clients.countOf(state.view)
      const names = clients.namesOf(state.view)
      return h.div
        .attr('data-server-clients', 'chip')
        .style({ position: 'relative', display: 'inline-block' })
        .children(
          h.button
            .attr('type', 'button')
            .attr('aria-expanded', state.open ? 'true' : 'false')
            .attr('aria-label', `Connected clients: ${count}`)
            .attr('title', names === '' ? count : names)
            .on('click', Message.Toggled())
            .style(chipStyle)
            .children(h.span.children(count)),
          ...(state.open
            ? [
                h.ul
                  .attr('aria-label', 'Connected clients')
                  .style(listStyle)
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
                          ...row.calls.map(call => h.span.style(metaStyle).children(call)),
                        )
                    }),
                  ),
              ]
            : []),
        )
    },
  })

  return { component: Chip.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const clients = clientsOf(api)
  /** `pollMillis` lets the layout (or a test) tune the timer; the shell's status bar passes {}. */
  const Input = Schema.Struct({ pollMillis: Schema.optionalKey(Schema.Number) })
  const Message = api.defineMessageUnion(clients.messageFields)

  const Poll = api.Command.define('ServerClientsPoll', {
    args: { delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ delayMillis }) =>
      Effect.andThen(
        Effect.sleep(delayMillis),
        Effect.map(clients.ask(), answer => ('view' in answer ? Message.Seen({ view: answer.view }) : Message.Failed({ denied: answer.denied }))),
      ),
  })
  const intervalOf = input => (typeof input.pollMillis === 'number' ? input.pollMillis : pollMillis)

  const view = api.defineView((state, _input, h) => {
    if (state.blocked) return h.span([h.DataAttribute('server-clients', 'hidden'), h.Role('status')], [])
    if (state.view === null) return h.span([h.DataAttribute('server-clients', 'hidden')], [])
    const count = clients.countOf(state.view)
    const names = clients.namesOf(state.view)
    return h.div(
      [h.DataAttribute('server-clients', 'chip'), h.Style({ position: 'relative', display: 'inline-block' })],
      [
        h.button(
          [
            h.Type('button'),
            h.AriaExpanded(state.open),
            h.AriaLabel(`Connected clients: ${count}`),
            h.Title(names === '' ? count : names),
            h.OnClick(Message.Toggled()),
            h.Style(chipStyle),
          ],
          [h.span([], [count])],
        ),
        state.open
          ? h.ul(
              [h.AriaLabel('Connected clients'), h.Style(listStyle)],
              state.view.clients.map(session => {
                const row = rowOf(session, clients)
                return h.li(
                  [h.DataAttribute('server-client', session.id), h.DataAttribute('kind', session.transport), h.Style(rowStyle)],
                  [h.span([], [row.who]), h.span([h.Style(metaStyle)], [row.where]), ...row.calls.map(call => h.span([h.Style(metaStyle)], [call]))],
                )
              }),
            )
          : null,
      ],
    )
  })

  return api.hosted({
    State: clients.State,
    Message,
    Input,
    init: () => [clients.started(), [Poll({ delayMillis: 0 })]],
    update: (state, message, input) => {
      const next = clients.transition(state, message, intervalOf(input))
      return { model: next.state, commands: next.run.map(run => Poll({ delayMillis: run.delayMillis })) }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
