// "3 watching" in the thread header: initials of who else has the thread open, opening the list with how and since
// when. The slot passes { threadId }; the chip heartbeats presence.watch every heartbeatMillis the answer names, and
// each answer is the current view, so the chip needs no subscription. A hidden tab or a page being unloaded leaves
// (presence.leave) and stops heartbeating; showing the tab again watches at once. Closing the thread stops the
// heartbeats and the lease expires on its own. An Effect UI component on a page with the plugin UI API v2, the Foldkit
// body on an older page; both share the calls, the visibility wait and one transition per message.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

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

/** The watch view's shapes, the three calls, and what each message does: `{ state, run }`, `run` the calls to start. */
const presence = api => {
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

  /** A heartbeat after `delayMillis`: `{ view }`, or the error the chip carries as its title. */
  const watch = (threadId, session, delayMillis) =>
    Effect.andThen(
      Effect.sleep(delayMillis),
      Effect.match(api.invoke('presence.watch', { thread: threadId, via: 'web', session }), {
        onSuccess: output => {
          const view = decodeView(output)
          return view._tag === 'Some' ? { view: view.value } : { error: 'Presence had an unexpected shape; reload the page.' }
        },
        onFailure: error => ({ error: `${error?.message ?? 'Presence could not be read'}. Reopen the thread to retry.` }),
      }),
    )

  // Best effort: a page being unloaded may not finish the call, and the lease then expires after ttlMillis.
  const leave = (threadId, session) => Effect.ignore(api.invoke('presence.leave', { thread: threadId, session }))

  /**
   * Resolves with the next visibility flip away from `hidden`: 'hidden' when the tab is hidden or the page unloads
   * (pagehide), 'shown' when it becomes visible again. Without a document (a server render) it never resolves.
   */
  const visibility = hidden =>
    Effect.callback(resume => {
      const page = globalThis.document
      if (page === undefined) return
      const onVisibility = () => {
        if (!hidden && page.visibilityState === 'hidden') resume(Effect.succeed('hidden'))
        if (hidden && page.visibilityState === 'visible') resume(Effect.succeed('shown'))
      }
      const onPageHide = () => {
        if (!hidden) resume(Effect.succeed('hidden'))
      }
      page.addEventListener('visibilitychange', onVisibility)
      globalThis.addEventListener?.('pagehide', onPageHide)
      return Effect.sync(() => {
        page.removeEventListener('visibilitychange', onVisibility)
        globalThis.removeEventListener?.('pagehide', onPageHide)
      })
    })

  const started = () => ({ session: newSession(), open: false, hidden: false, view: null, error: null })

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Toggled':
        return { state: { ...state, open: !state.open }, run: [] }
      case 'Seen':
        // A heartbeat that landed after the tab was hidden renewed the lease: leave again, schedule nothing.
        if (state.hidden) return { state, run: [{ _tag: 'Leave' }] }
        return { state: { ...state, view: message.view, error: null }, run: [{ _tag: 'Watch', delayMillis: message.view.heartbeatMillis }] }
      case 'Failed':
        return { state: { ...state, error: message.error }, run: [] }
      case 'Hidden':
        if (state.hidden) return { state, run: [] }
        return { state: { ...state, hidden: true, open: false }, run: [{ _tag: 'Leave' }, { _tag: 'Await', hidden: true }] }
      case 'Shown':
        if (!state.hidden) return { state, run: [] }
        return {
          state: { ...state, hidden: false },
          run: [
            { _tag: 'Watch', delayMillis: 0 },
            { _tag: 'Await', hidden: false },
          ],
        }
      case 'Left':
        return { state, run: [] }
    }
  }

  return { View, State, watch, leave, visibility, started, transition }
}

const messageFields = (Schema, View) => ({ Toggled: {}, Seen: { view: View }, Failed: { error: Schema.String }, Hidden: {}, Shown: {}, Left: {} })

const effectUi = api => {
  const { Schema, Effect } = api
  const { View, State, watch, leave, visibility, started, transition } = presence(api)
  const Message = api.ui.UiSchema.TaggedEnum(messageFields(Schema, View))
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Watch extends api.ui.Command.Service()('presence/Watch', { args: { session: Schema.String, delayMillis: Schema.Number }, success: Message }) {}
  class Leave extends api.ui.Command.Service()('presence/Leave', { args: { session: Schema.String }, success: Message }) {}
  class AwaitVisibility extends api.ui.Command.Service()('presence/AwaitVisibility', { args: { hidden: Schema.Boolean }, success: Message }) {}
  const services = [
    Watch.toLayer(
      Effect.succeed(({ session, delayMillis }) =>
        api.params.use(params =>
          Effect.map(watch(params.threadId ?? '', session, delayMillis), seen =>
            'error' in seen ? Message.Failed({ error: seen.error }) : Message.Seen({ view: seen.view }),
          ),
        ),
      ),
    ),
    Leave.toLayer(Effect.succeed(({ session }) => api.params.use(params => Effect.as(leave(params.threadId ?? '', session), Message.Left())))),
    AwaitVisibility.toLayer(Effect.succeed(({ hidden }) => Effect.map(visibility(hidden), flip => (flip === 'hidden' ? Message.Hidden() : Message.Shown())))),
  ]
  const commandOf = (session, run) =>
    run._tag === 'Watch'
      ? Watch.make({ session, delayMillis: run.delayMillis })
      : run._tag === 'Leave'
        ? Leave.make({ session })
        : AwaitVisibility.make({ hidden: run.hidden })
  const step = ($, message) => {
    const next = transition($.model, message)
    return $.set(next.state).run(...next.run.map(run => commandOf(next.state.session, run)))
  }

  const Chip = api.html.Html.component({ name: 'Watching', model: State, message: Message, events: Events }).make({
    init: $ => {
      const state = started()
      return $.set(state).run(Watch.make({ session: state.session, delayMillis: 0 }), AwaitVisibility.make({ hidden: false }))
    },
    update: { Toggled: step, Seen: step, Failed: step, Hidden: step, Shown: step, Left: step },
    view: (h, state) => {
      if (state.error !== null) return h.span.attr('data-presence', 'error').attr('role', 'status').attr('title', state.error)
      const others = state.view === null ? [] : othersOf(state.view)
      if (others.length === 0) return h.span.attr('data-presence', 'alone')
      const people = distinct(others)
      const count = `${state.view.watching} watching`
      const names = people.map(labelOf).join(', ')
      return h.div
        .attr('data-presence', 'watching')
        .style({ position: 'relative', display: 'inline-block' })
        .children(
          h.button
            .attr('type', 'button')
            .attr('aria-expanded', state.open ? 'true' : 'false')
            .attr('aria-label', `${count}: ${names}`)
            .attr('title', names)
            .on('click', Message.Toggled())
            .style(chipStyle)
            .children(
              h.span
                .attr('aria-hidden', 'true')
                .style({ display: 'inline-flex', paddingLeft: '6px' })
                .children(...people.slice(0, 3).map(watcher => h.span.key(watcher.participant).style(avatarStyle(watcher.stale)).children(initials(watcher)))),
              ...(people.length > 3 ? [h.span.attr('aria-hidden', 'true').children(`+${people.length - 3}`)] : []),
              h.span.children(count),
            ),
          ...(state.open
            ? [
                h.ul
                  .attr('aria-label', 'Watching this thread')
                  .style(listStyle)
                  .children(
                    ...others.map(watcher =>
                      h.li
                        .key(`${watcher.participant}:${watcher.via}`)
                        .attr('data-kind', watcher.kind)
                        .style(rowStyle(watcher.stale))
                        .children(
                          h.span
                            .attr('aria-hidden', 'true')
                            .style({ ...avatarStyle(watcher.stale), marginLeft: '0' })
                            .children(initials(watcher)),
                          h.span.style({ flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' }).children(labelOf(watcher)),
                          h.span
                            .style({ color: 'var(--mao-color-fg-muted)' })
                            .children([watcher.kind, watcher.via, watcher.stale ? `away ${age(watcher.ageMillis)}` : ''].filter(Boolean).join(' · ')),
                        ),
                    ),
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
  const { View, State, watch, leave, visibility, started, transition } = presence(api)
  const Input = Schema.Struct({ threadId: Schema.String })
  const Message = api.defineMessageUnion(messageFields(Schema, View))

  const Watch = api.Command.define('PresenceWatch', {
    args: { threadId: Schema.String, session: Schema.String, delayMillis: Schema.Number },
    messages: [Message.Seen, Message.Failed],
    execute: ({ threadId, session, delayMillis }) =>
      Effect.map(watch(threadId, session, delayMillis), seen => ('error' in seen ? Message.Failed({ error: seen.error }) : Message.Seen({ view: seen.view }))),
  })
  const Leave = api.Command.define('PresenceLeave', {
    args: { threadId: Schema.String, session: Schema.String },
    messages: [Message.Left],
    execute: ({ threadId, session }) => Effect.as(leave(threadId, session), Message.Left()),
  })
  const AwaitVisibility = api.Command.define('PresenceAwaitVisibility', {
    args: { hidden: Schema.Boolean },
    messages: [Message.Hidden, Message.Shown],
    execute: ({ hidden }) => Effect.map(visibility(hidden), flip => (flip === 'hidden' ? Message.Hidden() : Message.Shown())),
  })
  const commandOf = (threadId, session, run) =>
    run._tag === 'Watch'
      ? Watch({ threadId, session, delayMillis: run.delayMillis })
      : run._tag === 'Leave'
        ? Leave({ threadId, session })
        : AwaitVisibility({ hidden: run.hidden })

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
      const state = started()
      return [state, [Watch({ threadId: input.threadId, session: state.session, delayMillis: 0 }), AwaitVisibility({ hidden: false })]]
    },
    update: (state, message, input) => {
      const next = transition(state, message)
      return { model: next.state, commands: next.run.map(run => commandOf(input.threadId, next.state.session, run)) }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
