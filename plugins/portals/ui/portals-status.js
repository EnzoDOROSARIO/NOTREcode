// "2 portals" in the status bar: how many of the open thread's portals are reachable right now, and which. A Foldkit
// module on the plugin UI API v1. The slot passes { threadId }; the chip polls portals.list on a timer (v1 has no stream
// invoke: portals.changed is not an operation), so an expiry or a close from the CLI shows up without a reload. It
// renders nothing for a thread with no open portal, and hides for good when the caller may not read the list: a denial
// is not an error in the status bar.
export default api => {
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

  /** A token without the read, or one for a thread that no longer exists: hide and stop asking. */
  const isDenied = error => typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied'

  const Poll = api.Command.define('PortalsStatusPoll', {
    args: { threadId: Schema.String, delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ threadId, delayMillis }) =>
      Effect.andThen(
        Effect.sleep(delayMillis),
        Effect.match(api.invoke('portals.list', { thread: threadId }), {
          onSuccess: output => {
            const decoded = decodePortals(output)
            return decoded._tag === 'Some'
              ? Message.Seen({ portals: decoded.value.filter(portal => portal.status === 'open' && portal.closedAt === null) })
              : Message.Failed({ denied: false })
          },
          onFailure: error => Message.Failed({ denied: isDenied(error) }),
        }),
      ),
  })

  /** What one portal has left, at the moment the chip draws it. */
  const leftOf = portal => {
    const minutes = Math.max(0, Math.floor((portal.expiresAt - Date.now()) / 60_000))
    if (minutes < 60) return `${minutes}m left`
    const hours = Math.floor(minutes / 60)
    return `${hours}h ${minutes % 60}m left`
  }

  const detailOf = portal => [portal.port === undefined ? undefined : `127.0.0.1:${portal.port}`, portal.title, leftOf(portal)].filter(Boolean).join(' · ')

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
                  h.AriaLabel(`Portals on this thread: ${state.portals.length === 1 ? '1 portal' : `${state.portals.length} portals`}`),
                  h.Title(state.portals.map(detailOf).join(', ')),
                  h.OnClick(Message.Toggled()),
                  h.Style(chipStyle),
                ],
                [h.span([], [state.portals.length === 1 ? '1 portal' : `${state.portals.length} portals`])],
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
