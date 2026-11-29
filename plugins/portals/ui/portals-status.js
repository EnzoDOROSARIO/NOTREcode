// "2 portals" in the status bar: how many of the open thread's portals are reachable right now, and which — each with the
// three things a person does to one (open it in a tab, copy the link a viewer opens, close it for everyone). An Effect UI
// body on a page with the plugin UI API v2, the Foldkit body on an older page. The slot passes { threadId }; the chip
// polls portals.list on a timer, so an expiry or a close from the CLI shows up without a reload. It renders nothing for a
// thread with no open portal, and hides for good when the caller may not read the list: a denial is not an error in the
// status bar. Closing a portal ends every viewer's session, so the chip asks first and only then calls
// portals.close { confirm: true }.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

/** What one portal has left, at the moment the chip draws it. */
const leftOf = portal => {
  const minutes = Math.max(0, Math.floor((portal.expiresAt - Date.now()) / 60_000))
  if (minutes < 60) return `${minutes}m left`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m left`
}

const detailOf = portal => [portal.port === undefined ? undefined : `127.0.0.1:${portal.port}`, portal.title, leftOf(portal)].filter(Boolean).join(' · ')

const countOf = portals => (portals.length === 1 ? '1 portal' : `${portals.length} portals`)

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
  width: 'min(320px, 92vw)',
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
const actionsStyle = { display: 'flex', flexWrap: 'wrap', gap: '6px', paddingBlock: '2px 6px' }
const actionStyle = {
  minHeight: '44px',
  minWidth: '44px',
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '6px',
  background: 'var(--mao-color-bg)',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
  cursor: 'pointer',
}
/** The confirm step of a close carries the same weight as the close itself: it is the button a person means. */
const confirmStyle = { ...actionStyle, borderColor: 'var(--mao-color-danger, var(--mao-color-border))', fontWeight: '600' }
const noticeStyle = { color: 'var(--mao-color-fg-muted)', fontSize: '12px', margin: '4px 0 0', overflowWrap: 'anywhere' }

/**
 * The shapes, the reads and the three actions, with no framework in them: both bodies share the poll, the derivation and
 * the calls, so the rollback body cannot drift from the one the page draws.
 */
const portals = api => {
  const { Schema, Effect } = api

  const Portal = Schema.Struct({
    id: Schema.String,
    thread: Schema.String,
    owner: Schema.String,
    port: Schema.optional(Schema.Number),
    process: Schema.optional(Schema.NullOr(Schema.String)),
    title: Schema.String,
    createdAt: Schema.Number,
    expiresAt: Schema.Number,
    closedAt: Schema.NullOr(Schema.Number),
    status: Schema.String,
  })
  const decodePortals = Schema.decodeUnknownOption(Schema.Array(Portal))

  /** How often the chip asks: one indexed read per thread, so a person sees a close or an expiry within seconds. */
  const pollMillis = 15_000

  /** A token without the read, or one for a thread that no longer exists: hide and stop asking. */
  const isDenied = error => typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied'

  /** One read after `delayMillis`: the portals still open, or why the read failed. A closed or expired row is audit. */
  const read = (threadId, delayMillis) =>
    Effect.andThen(
      Effect.sleep(delayMillis),
      Effect.match(api.invoke('portals.list', { thread: threadId }), {
        onSuccess: output => {
          const decoded = decodePortals(output)
          return decoded._tag === 'Some'
            ? { portals: decoded.value.filter(portal => portal.status === 'open' && portal.closedAt === null) }
            : { failed: { denied: false } }
        },
        onFailure: error => ({ failed: { denied: isDenied(error) } }),
      }),
    )

  /** The link a viewer opens: a gateway ticket lasts 60 seconds, so the chip mints one per action and never keeps it. */
  const ticket = id =>
    Effect.match(api.invoke('portals.ticket', { id }), {
      onSuccess: output =>
        typeof output?.url === 'string' ? { url: output.url } : { notice: 'Portals answered no link for this portal. Reopen the chip to retry.' },
      onFailure: error => ({ notice: `${error?.message ?? 'The portal link could not be made'}. Reopen the chip to retry.` }),
    })

  /** `confirm: true` because a close ends every viewer's session at once: the chip asked, this is the answer. */
  const closePortal = id =>
    Effect.match(api.invoke('portals.close', { id, confirm: true }), {
      onSuccess: () => ({ closed: true }),
      onFailure: error => ({ notice: `${error?.message ?? 'The portal could not be closed'}. Reopen the chip to retry.` }),
    })

  /** Best effort: a page without a clipboard (or one that refuses it) says where to read the link instead. */
  const copy = url =>
    Effect.suspend(() => {
      const clipboard = globalThis.navigator?.clipboard
      return clipboard === undefined
        ? Effect.succeed({ notice: 'This page has no clipboard. Open the portal and copy its address from the tab.' })
        : Effect.match(
            Effect.tryPromise(() => clipboard.writeText(url)),
            {
              onSuccess: () => ({ copied: true }),
              onFailure: () => ({ notice: 'This browser refused the clipboard. Open the portal and copy its address from the tab.' }),
            },
          )
    })

  return { Portal, decodePortals, pollMillis, read, ticket, closePortal, copy }
}

const effectUi = api => {
  const { Schema, Effect } = api
  const { Portal, pollMillis, read, ticket, closePortal, copy } = portals(api)

  const Message = api.ui.UiSchema.TaggedEnum({
    Starting: { threadId: Schema.String },
    Seen: { portals: Schema.Array(Portal) },
    Failed: { denied: Schema.Boolean },
    Toggled: {},
    Asking: { id: Schema.String },
    Kept: {},
    OpenAsked: { id: Schema.String },
    CopyAsked: { id: Schema.String },
    CloseAsked: {},
    Opened: {},
    Copied: {},
    Closed: {},
    Noticed: { notice: Schema.String },
  })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const State = Schema.Struct({
    /** The thread the timer reads; empty until the page hands one over. */
    threadId: Schema.String,
    /** Only the portals still open: a closed or expired row belongs to the audit trail, not the status bar. */
    portals: Schema.NullOr(Schema.Array(Portal)),
    /** The thread closed, or the caller may not read the list: nothing to draw, no timer running. */
    hidden: Schema.Boolean,
    /** The list is open under the chip. */
    open: Schema.Boolean,
    /** The portal whose close is waiting on a second click: a close ends every viewer's session. */
    asking: Schema.NullOr(Schema.String),
    /** One line under the list: what the last action did, or what to do instead. */
    notice: Schema.NullOr(Schema.String),
  })

  class Poll extends api.ui.Command.Service()('portals/Poll', { args: { delayMillis: Schema.Number }, success: Message }) {}
  class OpenPortal extends api.ui.Command.Service()('portals/OpenPortal', { args: { id: Schema.String }, success: Message }) {}
  class CopyLink extends api.ui.Command.Service()('portals/CopyLink', { args: { id: Schema.String }, success: Message }) {}
  class ClosePortal extends api.ui.Command.Service()('portals/ClosePortal', { args: { id: Schema.String }, success: Message }) {}

  /** The thread is the page's, not the chip's: a slot body reads it through `api.params` in every call that needs it. */
  const services = [
    Poll.toLayer(
      Effect.succeed(({ delayMillis }) =>
        api.params.use(params => {
          const threadId = params.threadId ?? ''
          if (threadId === '') return Effect.succeed(Message.Starting({ threadId: '' }))
          return Effect.map(read(threadId, delayMillis), seen =>
            'portals' in seen ? Message.Seen({ portals: seen.portals }) : Message.Failed({ denied: seen.failed.denied }),
          )
        }),
      ),
    ),
    OpenPortal.toLayer(
      Effect.succeed(({ id }) =>
        Effect.map(ticket(id), made => {
          if (made.url === undefined) return Message.Noticed({ notice: made.notice })
          globalThis.open?.(made.url, '_blank', 'noopener')
          return Message.Opened()
        }),
      ),
    ),
    CopyLink.toLayer(
      Effect.succeed(({ id }) =>
        Effect.flatMap(ticket(id), made => {
          if (made.url === undefined) return Effect.succeed(Message.Noticed({ notice: made.notice }))
          return Effect.map(copy(made.url), done => (done.copied === true ? Message.Copied() : Message.Noticed({ notice: done.notice })))
        }),
      ),
    ),
    ClosePortal.toLayer(
      Effect.succeed(({ id }) => Effect.map(closePortal(id), done => (done.closed === true ? Message.Closed() : Message.Noticed({ notice: done.notice })))),
    ),
  ]
  const commandOf = run =>
    run._tag === 'Poll'
      ? Poll.make({ delayMillis: run.delayMillis })
      : run._tag === 'Open'
        ? OpenPortal.make({ id: run.id })
        : run._tag === 'Copy'
          ? CopyLink.make({ id: run.id })
          : ClosePortal.make({ id: run.id })

  /** The chip's own state, one entry per message: what it draws now and what to run next. */
  const step = (state, message) => {
    switch (message._tag) {
      case 'Starting':
        return message.threadId === ''
          ? { state: { ...state, threadId: '', portals: null, hidden: true, open: false, asking: null, notice: null }, run: [] }
          : {
              state: { ...state, threadId: message.threadId, hidden: false, open: false, asking: null, notice: null },
              run: [{ _tag: 'Poll', delayMillis: 0 }],
            }
      case 'Seen':
        return { state: { ...state, hidden: false, portals: message.portals }, run: [{ _tag: 'Poll', delayMillis: pollMillis }] }
      case 'Failed':
        return message.denied
          ? { state: { ...state, portals: null, hidden: true, open: false, asking: null }, run: [] }
          : { state: { ...state, portals: null }, run: [{ _tag: 'Poll', delayMillis: pollMillis }] }
      case 'Toggled':
        return { state: { ...state, open: !state.open, asking: null, notice: null }, run: [] }
      case 'Asking':
        return { state: { ...state, asking: message.id, notice: null }, run: [] }
      case 'Kept':
        return { state: { ...state, asking: null, notice: null }, run: [] }
      case 'OpenAsked':
        return { state: { ...state, notice: null }, run: [{ _tag: 'Open', id: message.id }] }
      case 'CopyAsked':
        return { state: { ...state, notice: null }, run: [{ _tag: 'Copy', id: message.id }] }
      case 'CloseAsked':
        return state.asking === null ? { state, run: [] } : { state: { ...state, notice: null }, run: [{ _tag: 'Close', id: state.asking }] }
      case 'Opened':
        return { state: { ...state, notice: null }, run: [] }
      case 'Copied':
        return { state: { ...state, asking: null, notice: 'Link copied. It opens this portal for one viewer for 60 seconds.' }, run: [] }
      case 'Closed':
        return {
          state: {
            ...state,
            portals: state.portals === null ? null : state.portals.filter(portal => portal.id !== state.asking),
            asking: null,
            notice: 'Portal closed for everyone.',
          },
          run: [{ _tag: 'Poll', delayMillis: 0 }],
        }
      case 'Noticed':
        return { state: { ...state, asking: null, notice: message.notice }, run: [] }
    }
  }

  const initial = { threadId: '', portals: null, hidden: true, open: false, asking: null, notice: null }
  const advance = ($, message) => {
    const next = step($.model, message)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const Chip = api.html.Html.component({ name: 'PortalsStatus', model: State, message: Message, events: Events }).make({
    init: $ => $.set(initial).run(Poll.make({ delayMillis: 0 })),
    update: {
      Starting: advance,
      Seen: advance,
      Failed: advance,
      Toggled: advance,
      Asking: advance,
      Kept: advance,
      OpenAsked: advance,
      CopyAsked: advance,
      CloseAsked: advance,
      Opened: advance,
      Copied: advance,
      Closed: advance,
      Noticed: advance,
    },
    view: (h, state) => {
      if (state.hidden || state.portals === null || state.portals.length === 0) return h.span.attr('data-portals-status', 'hidden').attr('role', 'status')
      const count = countOf(state.portals)
      const details = state.portals.map(detailOf).join(', ')
      return h.div
        .attr('data-portals-status', String(state.portals.length))
        .style({ position: 'relative', display: 'inline-block' })
        .children(
          h.button
            .attr('type', 'button')
            .attr('aria-expanded', state.open ? 'true' : 'false')
            .attr('aria-label', `Portals on this thread: ${count}`)
            .attr('title', details)
            .on('click', Message.Toggled())
            .style(chipStyle)
            .children(h.span.children(count)),
          ...(state.open
            ? [
                h.ul
                  .attr('aria-label', 'Portals on this thread')
                  .style(listStyle)
                  .children(
                    ...state.portals.map(portal =>
                      h.li
                        .key(portal.id)
                        .attr('data-portal', portal.id)
                        .attr('data-status', portal.status)
                        .style(rowStyle)
                        .children(
                          h.span.children(portal.title),
                          h.span.style(metaStyle).children(detailOf(portal)),
                          ...(state.asking === portal.id
                            ? [
                                h.div
                                  .style(actionsStyle)
                                  .children(
                                    h.span.children(`Close ${portal.title} for everyone?`),
                                    h.button
                                      .attr('type', 'button')
                                      .attr('aria-label', `Close ${portal.title} for everyone`)
                                      .on('click', Message.CloseAsked())
                                      .style(confirmStyle)
                                      .children('Close for everyone'),
                                    h.button
                                      .attr('type', 'button')
                                      .attr('aria-label', `Keep ${portal.title} open`)
                                      .on('click', Message.Kept())
                                      .style(actionStyle)
                                      .children('Keep it open'),
                                  ),
                              ]
                            : [
                                h.div.style(actionsStyle).children(
                                  h.button
                                    .attr('type', 'button')
                                    .attr('aria-label', `Open ${portal.title}`)
                                    .on('click', Message.OpenAsked({ id: portal.id }))
                                    .style(actionStyle)
                                    .children('Open'),
                                  h.button
                                    .attr('type', 'button')
                                    .attr('aria-label', `Copy the link to ${portal.title}`)
                                    .on('click', Message.CopyAsked({ id: portal.id }))
                                    .style(actionStyle)
                                    .children('Copy link'),
                                  // Ending every viewer's session is a decision: one click asks, the next one closes.
                                  h.button
                                    .attr('type', 'button')
                                    .attr('aria-label', `Close ${portal.title}`)
                                    .on('click', Message.Asking({ id: portal.id }))
                                    .style(actionStyle)
                                    .children('Close'),
                                ),
                              ]),
                        ),
                    ),
                  ),
                ...(state.notice === null ? [] : [h.p.attr('role', 'status').style(noticeStyle).children(state.notice)]),
              ]
            : []),
        )
    },
  })

  return { component: Chip.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Portal, pollMillis, read } = portals(api)

  const State = Schema.Struct({
    /** The thread the timer reads; empty until the shell passes one. */
    threadId: Schema.String,
    /** Only the portals still open: a closed or expired row belongs to the audit trail, not the status bar. */
    portals: Schema.NullOr(Schema.Array(Portal)),
    /** The thread closed, or the caller may not read the list: nothing to draw, no timer running. */
    hidden: Schema.Boolean,
    open: Schema.Boolean,
  })
  /** `threadId` is what the shell's status bar passes; `pollMillis` lets a test drive the timer. */
  const Input = Schema.Struct({ threadId: Schema.optionalKey(Schema.String), pollMillis: Schema.optionalKey(Schema.Number) })
  const Message = api.defineMessageUnion({
    Starting: { threadId: Schema.String },
    Seen: { portals: Schema.Array(Portal) },
    Failed: { denied: Schema.Boolean },
    Toggled: {},
  })

  /**
   * The slot keeps one instance across a thread switch and only hands the view a new input, so the timer starts from a
   * mount keyed by the thread the chip reads: a new thread mounts fresh, an unchanged one never restarts.
   */
  const Started = api.Mount.define('PortalsStatusStart', {
    args: { threadId: Schema.String },
    messages: [Message.Starting],
    execute: ({ threadId }) => Effect.succeed(Message.Starting({ threadId })),
  })

  const Poll = api.Command.define('PortalsStatusPoll', {
    args: { threadId: Schema.String, delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ threadId, delayMillis }) =>
      Effect.map(read(threadId, delayMillis), seen =>
        'portals' in seen ? Message.Seen({ portals: seen.portals }) : Message.Failed({ denied: seen.failed.denied }),
      ),
  })

  const view = api.defineView((state, input, h) => {
    const threadId = input.threadId ?? ''
    const chip =
      state.hidden || state.portals === null || state.portals.length === 0
        ? h.span([h.DataAttribute('portals-status', 'hidden'), h.Role('status')], [])
        : h.div(
            [h.DataAttribute('portals-status', String(state.portals.length)), h.Style({ position: 'relative', display: 'inline-block' })],
            [
              h.button(
                [
                  h.Type('button'),
                  h.AriaExpanded(state.open),
                  h.AriaLabel(`Portals on this thread: ${countOf(state.portals)}`),
                  h.Title(state.portals.map(detailOf).join(', ')),
                  h.OnClick(Message.Toggled()),
                  h.Style(chipStyle),
                ],
                [h.span([], [countOf(state.portals)])],
              ),
              state.open
                ? h.ul(
                    [h.AriaLabel('Portals on this thread'), h.Style(listStyle)],
                    state.portals.map(portal =>
                      h.li(
                        [h.DataAttribute('portal', portal.id), h.DataAttribute('status', portal.status), h.Style(rowStyle)],
                        [h.span([], [portal.title]), h.span([h.Style(metaStyle)], [detailOf(portal)])],
                      ),
                    ),
                  )
                : null,
            ],
          )
    // The key names the thread the timer reads: a switch mounts again and stops the old poll; the same thread keeps it.
    return h.keyed('div')(`portals-status:${threadId}`, [h.Style({ display: 'contents' }), h.OnMount(Started({ threadId }))], [chip])
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [{ threadId: '', portals: null, hidden: true, open: false }, []],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Starting':
          return message.threadId === ''
            ? { model: { ...state, threadId: '', portals: null, hidden: true, open: false }, commands: [] }
            : {
                model: { ...state, threadId: message.threadId, hidden: false, open: false },
                commands: [Poll({ threadId: message.threadId, delayMillis: 0 })],
              }
        case 'Seen':
          return {
            model: { ...state, hidden: false, portals: message.portals },
            commands: state.threadId === '' ? [] : [Poll({ threadId: state.threadId, delayMillis: input.pollMillis ?? pollMillis })],
          }
        case 'Failed':
          return message.denied
            ? { model: { ...state, portals: null, hidden: true, open: false }, commands: [] }
            : {
                model: { ...state, portals: null, open: false },
                commands: state.threadId === '' ? [] : [Poll({ threadId: state.threadId, delayMillis: pollMillis })],
              }
        case 'Toggled':
          return { model: { ...state, open: !state.open }, commands: [] }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
