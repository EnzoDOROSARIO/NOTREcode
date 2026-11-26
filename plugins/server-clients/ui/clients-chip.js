// "2 remote · 1 running" in the status bar: who else is on this installation's server right now and how many agent
// turns run. A Foldkit module on the plugin UI API v1. A process that serves no server, or a caller whose token lacks
// @admin, renders nothing (a denial is not an error in the status bar) and stops asking; otherwise it asks
// server.clients on a timer (v1 has no stream invoke: the subscription server.activity is for CLI and agent followers)
// and lists the sessions on click, so a phone reads the same answer the Clients panel shows.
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

  /** How often the chip asks while a session could connect: one in-memory query on the server, no per-call cost. */
  const pollMillis = 3_000

  const State = Schema.Struct({
    view: Schema.NullOr(View),
    /** This process serves no server, or the caller's token is not @admin: hidden for good, no timer running. */
    blocked: Schema.Boolean,
    open: Schema.Boolean,
  })
  /** `pollMillis` lets the layout (or a test) tune the timer; the shell's status bar passes {}. */
  const Input = Schema.Struct({ pollMillis: Schema.optionalKey(Schema.Number) })
  const Message = api.defineMessageUnion({
    Seen: { view: View },
    Failed: { denied: Schema.Boolean },
    Toggled: {},
  })

  /** A token the page never had @admin for: no point asking again. Any other failure retries slowly. */
  const isDenied = error => typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied'

  const Poll = api.Command.define('ServerClientsPoll', {
    args: { delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ delayMillis }) =>
      Effect.andThen(
        Effect.sleep(delayMillis),
        Effect.match(api.invoke('server.clients', {}), {
          onSuccess: output => {
            const view = decodeView(output)
            return view._tag === 'Some' ? Message.Seen({ view: view.value }) : Message.Failed({ denied: false })
          },
          onFailure: error => Message.Failed({ denied: isDenied(error) }),
        }),
      ),
  })

  const whoOf = session => session.client?.name ?? session.client?.kind ?? session.participant.id
  const whereOf = session => session.client?.host ?? session.remoteAddress ?? 'unknown address'
  const sinceOf = session => {
    const seconds = Math.max(0, Math.round((Date.now() - session.openedAt) / 1000))
    return seconds < 60 ? `${seconds}s ago` : seconds < 3_600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3_600)}h ago`
  }
  const callsOf = session => session.inFlight.map(call => (call.thread === null ? call.operation : `${call.operation} · thread ${call.thread}`))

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

  const view = api.defineView((state, _input, h) => {
    if (state.blocked) return h.span([h.DataAttribute('server-clients', 'hidden'), h.Role('status')], [])
    if (state.view === null) return h.span([h.DataAttribute('server-clients', 'hidden')], [])
    const count = `${state.view.remote} remote · ${state.view.activeTurns} running`
    const names = state.view.clients.map(session => `${whoOf(session)} on ${whereOf(session)}`).join(', ')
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
              state.view.clients.map(session =>
                h.li(
                  [h.DataAttribute('server-client', session.id), h.DataAttribute('kind', session.transport), h.Style(rowStyle)],
                  [
                    h.span(
                      [],
                      [
                        [whoOf(session), session.participant.id === '' ? '' : `as ${session.participant.id}`].filter(Boolean).join(' '),
                        session.self ? ' · this session' : '',
                      ],
                    ),
                    h.span([h.Style(metaStyle)], [[whereOf(session), session.via, sinceOf(session)].join(' · ')]),
                    ...callsOf(session).map(call => h.span([h.Style(metaStyle)], [call])),
                  ],
                ),
              ),
            )
          : null,
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [{ view: null, blocked: false, open: false }, [Poll({ delayMillis: 0 })]],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Seen': {
          const visible = message.view.serving && (message.view.remote > 0 || message.view.activeTurns > 0)
          const blocked = !message.view.serving
          return {
            model: { view: visible ? message.view : null, blocked, open: blocked ? false : state.open },
            commands: blocked ? [] : [Poll({ delayMillis: input.pollMillis ?? pollMillis })],
          }
        }
        case 'Failed':
          return message.denied
            ? { model: { ...state, view: null, blocked: true, open: false }, commands: [] }
            : { model: { ...state, view: null, open: false }, commands: [Poll({ delayMillis: 15_000 })] }
        case 'Toggled':
          return { model: { ...state, open: !state.open } }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
