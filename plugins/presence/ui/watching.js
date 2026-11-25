// "3 watching" in the thread header: initials of who else has the thread open, opening the list with how and since
// when. A Foldkit module on the plugin UI API. The slot passes { threadId }; the chip heartbeats presence.watch every
// heartbeatMillis the answer names, and each answer is the current view, so the chip needs no subscription. A hidden tab
// or a page being unloaded leaves (presence.leave) and stops heartbeating; showing the tab again watches at once.
// Closing the thread stops the heartbeats and the lease expires on its own.
export default api => {
  const { Schema, Effect } = api
  const Watcher = Schema.Struct({
    participant: Schema.String,
    kind: Schema.String,
    via: Schema.String,
    name: Schema.NullOr(Schema.String),
    runId: Schema.NullOr(Schema.String),
    ageMillis: Schema.Number,
    stale: Schema.Boolean,
  })
  const View = Schema.Struct({
    watching: Schema.Number,
    watchers: Schema.Array(Watcher),
    heartbeatMillis: Schema.Number,
    self: Schema.Struct({ participant: Schema.String, session: Schema.String }),
  })
  const decodeView = Schema.decodeUnknownOption(View)
  const State = Schema.Struct({
    session: Schema.String,
    open: Schema.Boolean,
    hidden: Schema.Boolean,
    view: Schema.NullOr(View),
    error: Schema.NullOr(Schema.String),
  })
  const Input = Schema.Struct({ threadId: Schema.String })
  const Message = api.defineMessageUnion({
    Toggled: {},
    Seen: { view: View },
    Failed: { error: Schema.String },
    Hidden: {},
    Shown: {},
    Left: {},
  })

  const Watch = api.Command.define('PresenceWatch', {
    args: { threadId: Schema.String, session: Schema.String, delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ threadId, session, delayMillis }) =>
      Effect.andThen(
        Effect.sleep(delayMillis),
        Effect.match(api.invoke('presence.watch', { thread: threadId, via: 'web', session }), {
          onSuccess: output => {
            const view = decodeView(output)
            return view._tag === 'Some' ? Message.Seen({ view: view.value }) : Message.Failed({ error: 'Presence had an unexpected shape; reload the page.' })
          },
          onFailure: error => Message.Failed({ error: `${error?.message ?? 'Presence could not be read'}. Reopen the thread to retry.` }),
        }),
      ),
  })

  const Leave = api.Command.define('PresenceLeave', {
    args: { threadId: Schema.String, session: Schema.String },
    messages: [Message.Left],
    // Best effort: a page being unloaded may not finish the call, and the lease then expires after ttlMillis.
    execute: ({ threadId, session }) =>
      Effect.match(api.invoke('presence.leave', { thread: threadId, session }), { onSuccess: () => Message.Left(), onFailure: () => Message.Left() }),
  })

  /**
   * Resolves with the next visibility flip away from `hidden`: Hidden when the tab is hidden or the page unloads
   * (pagehide), Shown when it becomes visible again. Without a document (a server render) it never resolves.
   */
  const AwaitVisibility = api.Command.define('PresenceAwaitVisibility', {
    args: { hidden: Schema.Boolean },
    messages: [Message.Hidden, Message.Shown],
    execute: ({ hidden }) =>
      Effect.callback(resume => {
        const page = globalThis.document
        if (page === undefined) return
        const onVisibility = () => {
          if (!hidden && page.visibilityState === 'hidden') resume(Effect.succeed(Message.Hidden()))
          if (hidden && page.visibilityState === 'visible') resume(Effect.succeed(Message.Shown()))
        }
        const onPageHide = () => {
          if (!hidden) resume(Effect.succeed(Message.Hidden()))
        }
        page.addEventListener('visibilitychange', onVisibility)
        globalThis.addEventListener?.('pagehide', onPageHide)
        return Effect.sync(() => {
          page.removeEventListener('visibilitychange', onVisibility)
          globalThis.removeEventListener?.('pagehide', onPageHide)
        })
      }),
  })

  const newSession = () => {
    const bytes = new Uint8Array(8)
    globalThis.crypto.getRandomValues(bytes)
    return `web-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
  }

  const labelOf = watcher => watcher.name ?? watcher.participant.replace(/^run:/, 'agent ')
  const initials = watcher => {
    const words = labelOf(watcher)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
    return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)).toUpperCase()
  }
  const age = ms => {
    const seconds = Math.max(0, Math.round(ms / 1000))
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`
  }
  /** Everyone but the viewer (any of their tabs): alone on a thread, the chip shows nothing. */
  const othersOf = view => view.watchers.filter(watcher => watcher.participant !== view.self.participant)
  const distinct = watchers => [...new Map(watchers.map(watcher => [watcher.participant, watcher])).values()]

  const chipStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    minHeight: '44px',
    minWidth: '44px',
    maxWidth: 'min(280px, 60vw)',
    padding: '0 10px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '999px',
    background: 'var(--mao-color-bg)',
    color: 'var(--mao-color-fg)',
    font: 'inherit',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  }
  const avatarStyle = stale => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    marginLeft: '-6px',
    borderRadius: '999px',
    border: '2px solid var(--mao-color-bg)',
    background: 'var(--mao-color-bg-muted, var(--mao-color-border))',
    fontSize: '11px',
    fontWeight: '600',
    opacity: stale ? '0.5' : '1',
  })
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
    background: 'var(--mao-color-bg)',
    color: 'var(--mao-color-fg)',
  }
  const rowStyle = stale => ({ display: 'flex', gap: '8px', alignItems: 'center', minHeight: '44px', opacity: stale ? '0.6' : '1' })

  const view = api.defineView((state, _input, h) => {
    if (state.error !== null) return h.span([h.DataAttribute('presence', 'error'), h.Role('status'), h.Title(state.error)], [])
    const others = state.view === null ? [] : othersOf(state.view)
    if (others.length === 0) return h.span([h.DataAttribute('presence', 'alone')], [])
    const people = distinct(others)
    const count = `${state.view.watching} watching`
    const names = people.map(labelOf).join(', ')
    return h.div(
      [h.DataAttribute('presence', 'watching'), h.Style({ position: 'relative', display: 'inline-block' })],
      [
        h.button(
          [h.Type('button'), h.AriaExpanded(state.open), h.AriaLabel(`${count}: ${names}`), h.Title(names), h.OnClick(Message.Toggled()), h.Style(chipStyle)],
          [
            h.span(
              [h.AriaHidden(true), h.Style({ display: 'inline-flex', paddingLeft: '6px' })],
              people.slice(0, 3).map(watcher => h.span([h.Style(avatarStyle(watcher.stale))], [initials(watcher)])),
            ),
            people.length > 3 ? h.span([h.AriaHidden(true)], [`+${people.length - 3}`]) : null,
            h.span([], [count]),
          ],
        ),
        state.open
          ? h.ul(
              [h.AriaLabel('Watching this thread'), h.Style(listStyle)],
              others.map(watcher =>
                h.li(
                  [h.DataAttribute('kind', watcher.kind), h.Style(rowStyle(watcher.stale))],
                  [
                    h.span([h.AriaHidden(true), h.Style({ ...avatarStyle(watcher.stale), marginLeft: '0' })], [initials(watcher)]),
                    h.span([h.Style({ flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' })], [labelOf(watcher)]),
                    h.span(
                      [h.Style({ color: 'var(--mao-color-fg-muted)' })],
                      [[watcher.kind, watcher.via, watcher.stale ? `away ${age(watcher.ageMillis)}` : ''].filter(Boolean).join(' · ')],
                    ),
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
    init: input => {
      const session = newSession()
      return [
        { session, open: false, hidden: false, view: null, error: null },
        [Watch({ threadId: input.threadId, session, delayMillis: 0 }), AwaitVisibility({ hidden: false })],
      ]
    },
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Toggled':
          return { model: { ...state, open: !state.open } }
        case 'Seen':
          // A heartbeat that landed after the tab was hidden renewed the lease: leave again, schedule nothing.
          if (state.hidden) return { model: state, commands: [Leave({ threadId: input.threadId, session: state.session })] }
          return {
            model: { ...state, view: message.view, error: null },
            commands: [Watch({ threadId: input.threadId, session: state.session, delayMillis: message.view.heartbeatMillis })],
          }
        case 'Failed':
          return { model: { ...state, error: message.error } }
        case 'Hidden':
          if (state.hidden) return { model: state }
          return {
            model: { ...state, hidden: true, open: false },
            commands: [Leave({ threadId: input.threadId, session: state.session }), AwaitVisibility({ hidden: true })],
          }
        case 'Shown':
          if (!state.hidden) return { model: state }
          return {
            model: { ...state, hidden: false },
            commands: [Watch({ threadId: input.threadId, session: state.session, delayMillis: 0 }), AwaitVisibility({ hidden: false })],
          }
        case 'Left':
          return { model: state }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
