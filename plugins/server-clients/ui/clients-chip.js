// "2 remote clients · 1 turn running" in the status bar: who else is connected to this installation's server right now
// (another browser, a `mao` on another machine) and how many agent turns it runs. A process that serves no server, or a
// caller whose token lacks @admin, renders nothing (a denial is not an error in the status bar) and stops asking;
// otherwise it asks server.clients on a timer. A press opens, above the bar, who is connected, from where, and what each
// one runs, with Open on a call that belongs to a thread and a way to the Clients panel and its history, on the kit's
// Popover like every other popover of the page.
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
    /** Thread titles by id, asked once per id; `''` is a thread that has none or that this caller cannot read. */
    titles: Schema.Record(Schema.String, Schema.String),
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

  /** Every thread id a session's calls name, once. */
  const threadIdsOf = view => [...new Set(view.clients.flatMap(session => session.inFlight.flatMap(call => (call.thread === null ? [] : [call.thread]))))]

  /** One `threads.get` per id: its title, or `''` when it has none or the read is refused (the row keeps the short id). */
  const askTitles = ids =>
    Effect.map(
      Effect.forEach(
        ids,
        id =>
          Effect.match(api.invoke('threads.get', { thread: id }), {
            onSuccess: output => [id, typeof output?.title === 'string' ? output.title : ''],
            onFailure: () => [id, ''],
          }),
        { concurrency: 4 },
      ),
      Object.fromEntries,
    )

  const started = () => ({ view: null, blocked: false, open: false, titles: {} })

  const messageFields = {
    Seen: { view: View },
    Titled: { titles: Schema.Record(Schema.String, Schema.String) },
    Failed: { denied: Schema.Boolean },
    /** The kit's popover asked to open (a press on the chip) or to close (the chip again, a press outside, Escape). */
    ListOpened: {},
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
        const unknown = visible ? threadIdsOf(message.view).filter(id => !(id in state.titles)) : []
        return {
          state: { ...state, view: visible ? message.view : null, blocked, open: blocked ? false : state.open },
          run: blocked ? [] : [{ delayMillis: pollMillis }, ...(unknown.length === 0 ? [] : [{ titles: unknown }])],
        }
      }
      case 'Titled':
        return { state: { ...state, titles: { ...state.titles, ...message.titles } }, run: [] }
      case 'Failed':
        return message.denied
          ? { state: { ...state, view: null, blocked: true, open: false }, run: [] }
          : { state: { ...state, view: null, open: false }, run: [{ delayMillis: retryMillis }] }
      case 'ListOpened':
        return { state: { ...state, open: true }, run: [] }
      case 'Closed':
      case 'Opened':
        return { state: { ...state, open: false }, run: [] }
    }
  }

  return { State, ask, askTitles, started, transition, messageFields, whoOf, whereOf, sinceOf, countOf, namesOf, plural }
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
// Above the chip, opaque: the kit places it in the top layer, so no pane clips it and the bar's edge does not hide it.
const listStyle = {
  boxSizing: 'border-box',
  width: 'min(360px, calc(100vw - 16px))',
  maxHeight: 'min(480px, 60vh)',
  overflow: 'auto',
  margin: '0',
  padding: '6px',
  display: 'flex',
  flexDirection: 'column',
  gap: '0',
  border: '1px solid var(--mao-color-border)',
  borderRadius: 'var(--mao-radius-lg, 8px)',
  background: 'var(--mao-color-bg-raised)',
  color: 'var(--mao-color-fg)',
  boxShadow: 'var(--mao-elevation-popover)',
  fontSize: '13px',
}
/** The kit's top-layer `dialog` and positioner draw nothing of their own: the list is the surface. */
const floatingStyle = { margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible' }
const headStyle = { margin: '0', padding: '4px 6px 6px', color: 'var(--mao-color-fg-muted)', fontSize: '12px', fontWeight: '500' }
const rowsStyle = { listStyle: 'none', margin: '0', padding: '0', display: 'flex', flexDirection: 'column' }
// One session per block, divided by a hairline rather than boxed: DSH's popovers keep one surface.
const rowStyle = { display: 'flex', flexDirection: 'column', gap: '2px', padding: '8px 6px', borderTop: '1px solid var(--mao-color-border)' }
const nameStyle = { display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0', fontWeight: '500' }
const badgeStyle = {
  flex: 'none',
  padding: '0 6px',
  borderRadius: 'var(--mao-radius-full, 999px)',
  background: 'var(--mao-color-bg-active)',
  color: 'var(--mao-color-fg-muted)',
  fontSize: '11px',
  fontWeight: '500',
}
const ageStyle = { marginLeft: 'auto', flex: 'none', color: 'var(--mao-color-fg-subtle)', fontSize: '12px', fontWeight: '400' }
const metaStyle = { color: 'var(--mao-color-fg-muted)', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
// An inline style has no media rule: 44 px under a 600 px wide viewport (a finger), the desktop height above it.
const touchHeight = desktop => `clamp(${desktop}px, calc(44px - (100vw - 599px) * 1000), 44px)`
// A thread is one row the whole width of the block, pressed to open it: Live Share's participant list follows on a press.
const threadStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  width: '100%',
  minHeight: touchHeight(28),
  margin: '0 -6px',
  padding: '0 6px',
  border: '0',
  borderRadius: 'var(--mao-radius-sm, 4px)',
  background: 'transparent',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
  fontSize: '12px',
  textAlign: 'left',
  cursor: 'pointer',
  boxSizing: 'content-box',
}
const dotStyle = running => ({
  flex: 'none',
  width: '6px',
  height: '6px',
  borderRadius: '50%',
  background: running ? 'var(--mao-color-accent)' : 'var(--mao-color-fg-subtle)',
})
const titleStyle = { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const stateStyle = { flex: 'none', color: 'var(--mao-color-fg-subtle)' }
const actionStyle = {
  flex: 'none',
  minHeight: '24px',
  padding: '0 8px',
  border: '0',
  borderRadius: 'var(--mao-radius-md, 6px)',
  background: 'transparent',
  color: 'var(--mao-color-accent-ink)',
  font: 'inherit',
  fontSize: '12px',
  cursor: 'pointer',
}
const footStyle = {
  ...actionStyle,
  alignSelf: 'stretch',
  textAlign: 'left',
  minHeight: touchHeight(32),
  padding: '0 6px',
  borderTop: '1px solid var(--mao-color-border)',
  borderRadius: '0',
}

/** `6d23cd3a-9ff9-…` → `6d23cd3a`: a thread named the way the CLI and the rows' refs name it. */
const shortId = id => id.slice(0, 8)

/**
 * What a session shows: who it is, where it comes from, the threads it has open (each with Open), and how many other
 * live updates it holds — counted, not listed: a page keeps a dozen streams (`runs.watch`, `agent.events`…) that say
 * nothing to the person reading the popover.
 */
const rowOf = (session, clients, titles) => {
  const ids = [...new Set(session.inFlight.flatMap(call => (call.thread === null ? [] : [call.thread])))]
  // A thread is running a turn while one of its calls is `agent.run`; otherwise the session only watches it. A thread
  // reads as its title; one with none, or that this caller may not read, keeps the short id the CLI prints.
  const threads = ids.map(id => ({
    id,
    title: titles[id] || shortId(id),
    running: session.inFlight.some(call => call.thread === id && call.operation === 'agent.run'),
  }))
  const others = session.inFlight.filter(call => call.thread === null).length
  return {
    who: clients.whoOf(session),
    self: session.self,
    age: clients.sinceOf(session).replace(/ ago$/u, ''),
    where: [clients.whereOf(session), session.remote ? 'remote' : 'this machine', session.participant.id === '' ? '' : `as ${session.participant.id}`]
      .filter(Boolean)
      .join(' · '),
    threads,
    others,
  }
}

const effectUi = api => {
  const { Schema, Effect } = api
  const clients = clientsOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(clients.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({ OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) } })

  /** One timer, one ask: the status bar passes the chip no input, so it keeps its own period. */
  class Poll extends api.ui.Command.Service()('server-clients/Poll', { args: { delayMillis: Schema.Number }, success: Message }) {}
  class Titles extends api.ui.Command.Service()('server-clients/Titles', { args: { ids: Schema.Array(Schema.String) }, success: Message }) {}
  const services = [
    Titles.toLayer(Effect.succeed(({ ids }) => Effect.map(clients.askTitles(ids), titles => Message.Titled({ titles })))),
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
    return $.set(next.state).run(...next.run.map(run => ('titles' in run ? Titles.make({ ids: run.titles }) : Poll.make({ delayMillis: run.delayMillis }))))
  }

  const Chip = api.html.Html.component({ name: 'ServerClientsChip', model: clients.State, message: Message, events: Events }).make({
    init: $ => {
      const state = clients.started()
      return $.set(state).run(Poll.make({ delayMillis: 0 }))
    },
    update: {
      Seen: step,
      Titled: step,
      Failed: step,
      ListOpened: step,
      Closed: step,
      Opened: ($, message) =>
        step($, message).emit(Events.OpenPanel({ kind: message.kind, params: message.threadId === '' ? {} : { threadId: message.threadId } })),
    },
    view: (h, state) => {
      if (state.blocked) return h.span.attr('data-server-clients', 'hidden').attr('role', 'status')
      if (state.view === null) return h.span.attr('data-server-clients', 'hidden')
      const count = clients.countOf(state.view)
      const names = clients.namesOf(state.view)
      const thread = ({ id: threadId, title, running }) =>
        h.li
          .key(threadId)
          .attr('data-call-thread', threadId)
          .children(
            h.button
              .attr('type', 'button')
              .attr('data-open-thread', threadId)
              .attr('aria-label', `Open ${title}`)
              .attr('data-tip', title)
              .attr('data-tip-when', 'cut')
              .on('click', Message.Opened({ kind: 'thread', threadId }))
              .style(threadStyle)
              .children(
                h.span.style(dotStyle(running)).attr('aria-hidden', 'true'),
                h.span.style(titleStyle).children(title),
                h.span.style(stateStyle).children(running ? 'Running a turn' : 'Watching'),
              ),
          )
      const list = () =>
        h.div
          .attr('aria-label', 'Connected clients')
          .attr('data-server-clients-list', '')
          .style(listStyle)
          .children(
            h.p.style(headStyle).children(`Connected · ${count}`),
            h.ul
              .attr('aria-label', 'Connected clients')
              .style(rowsStyle)
              .children(
                ...state.view.clients.map(session => {
                  const row = rowOf(session, clients, state.titles)
                  return h.li
                    .key(session.id)
                    .attr('data-server-client', session.id)
                    .attr('data-kind', session.transport)
                    .style(rowStyle)
                    .children(
                      h.span.style(nameStyle).children(
                        h.span.style({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }).children(row.who),
                        ...(row.self ? [h.span.style(badgeStyle).children('This page')] : []),
                        h.span
                          .style(ageStyle)
                          .attr('data-tip', `Connected ${clients.sinceOf(session)}`)
                          .children(row.age),
                      ),
                      h.span.style(metaStyle).attr('data-tip', row.where).attr('data-tip-when', 'cut').children(row.where),
                      ...(row.threads.length === 0
                        ? []
                        : [
                            h.ul
                              .style(rowsStyle)
                              .attr('aria-label', 'Open threads')
                              .children(...row.threads.map(thread)),
                          ]),
                      ...(row.others === 0
                        ? []
                        : [
                            h.span
                              .style(metaStyle)
                              .attr('data-live-updates', String(row.others))
                              .children(clients.plural(row.others, 'live update', 'live updates')),
                          ]),
                    )
                }),
              ),
            h.button
              .attr('type', 'button')
              .attr('data-open-clients-panel', '')
              .on('click', Message.Opened({ kind: 'server-clients.clients', threadId: '' }))
              .style(footStyle)
              .children('Clients panel and history'),
          )
      // The kit's Popover, the page's one popover contract (golden rule 15): it hangs above the chip, a press on the chip,
      // outside it or Escape asks to close, and the focus goes back to the chip.
      return h.div
        .attr('data-server-clients', 'chip')
        .style({ display: 'inline-flex' })
        .children(
          api.kit.Popover(h, {
            key: 'server-clients-list',
            props: {
              open: state.open,
              id: 'server-clients-list',
              triggerId: 'server-clients-chip',
              side: 'top',
              align: 'start',
              sideOffset: 6,
              collisionPadding: 8,
            },
            onEmit: {
              RequestedOpen: () => Message.ListOpened(),
              RequestedClose: () => Message.Closed(),
              Settled: () => undefined,
            },
            view: popover => {
              const portal = popover.portal(h.dialog.style(floatingStyle))
              return h.span.style({ display: 'inline-flex' }).children(
                popover.trigger({
                  element: h.button
                    .attr('id', 'server-clients-chip')
                    .attr('aria-label', `Connected to this server: ${count}`)
                    .attr('data-tip', names === '' ? count : names)
                    .style(chipStyle)
                    .children(h.span.children(count)),
                }),
                ...(portal === undefined ? [] : [portal.children(popover.positioner(h.div.style(floatingStyle)).children(popover.popup(list())))]),
              )
            },
          }),
        )
    },
  })

  return { component: Chip.pipe(api.ui.Component.provide(services)), events: Events }
}
