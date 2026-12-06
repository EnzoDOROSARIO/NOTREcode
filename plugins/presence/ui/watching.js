// "3 watching" in the thread header: initials of who else has the thread open, opening the list with how and since
// when. The slot passes { threadId }; the chip heartbeats presence.watch every heartbeatMillis the answer names, which
// keeps its lease, and follows presence.changed between beats (api.stream), so a person joining or leaving and a turn
// starting or ending show at once. A hidden tab or a page being unloaded leaves (presence.leave), stops heartbeating
// and stops following; showing the tab again watches at once. Closing the thread stops the heartbeats and the lease
// expires on its own.
export default api => effectUi(api)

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
const othersOf = (view, self) => view.watchers.filter(watcher => watcher.participant !== self)
const distinct = watchers => [...new Map(watchers.map(watcher => [watcher.participant, watcher])).values()]

// DSH's quiet header chip (`@maocode/web-plugin/header-chip`, lead decision 2026-12-03): 28 px, muted words, a hover
// fill; the thread header's phone targets lift it to 44 px on a phone.
const chipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  boxSizing: 'border-box',
  height: '28px',
  maxWidth: 'min(280px, 60vw)',
  padding: '0 8px',
  border: '1px solid transparent',
  borderRadius: 'var(--mao-radius-md, 6px)',
  background: 'transparent',
  color: 'var(--mao-color-fg-muted)',
  font: 'inherit',
  fontSize: '13px',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
}
const avatarStyle = stale => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '18px',
  height: '18px',
  marginLeft: '-5px',
  borderRadius: '999px',
  border: '2px solid var(--mao-color-bg)',
  background: 'var(--mao-color-bg-muted, var(--mao-color-border))',
  fontSize: '9px',
  fontWeight: '600',
  opacity: stale ? '0.5' : '1',
})
// The kit places it in the top layer under the chip: no pane clips it.
const listStyle = {
  boxSizing: 'border-box',
  margin: '0',
  boxShadow: 'var(--mao-elevation-popover)',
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
/** The kit's top-layer `dialog` and positioner draw nothing of their own: the list is the surface. */
const floatingStyle = { margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible' }
/** A row is the button that follows its watcher: the row's look, no button chrome, the whole width (Notion's avatar → jump). */
const followStyle = {
  width: '100%',
  padding: '0 4px',
  border: '0',
  borderRadius: 'var(--mao-radius-sm, 4px)',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
}
const rowStyle = stale => ({ display: 'flex', gap: '8px', alignItems: 'center', minHeight: '44px', opacity: stale ? '0.6' : '1' })

/** The watch view's shapes, the three calls, and what each message does: `{ state, run }`, `run` the calls to start. */
const presence = api => {
  const { Schema, Effect } = api
  const Focus = Schema.Struct({ panel: Schema.String, anchor: Schema.NullOr(Schema.String) })
  const Watcher = Schema.Struct({
    participant: Schema.String,
    kind: Schema.String,
    via: Schema.String,
    name: Schema.NullOr(Schema.String),
    runId: Schema.NullOr(Schema.String),
    focus: Schema.NullOr(Focus),
    ageMillis: Schema.Number,
    stale: Schema.Boolean,
  })
  /** The thread's watchers, as `presence.changed` sends them and every heartbeat answers them. */
  const Listed = Schema.Struct({ watching: Schema.Number, watchers: Schema.Array(Watcher), heartbeatMillis: Schema.Number })
  /** A heartbeat's answer: the list, and who the viewer is (the chip leaves the viewer's own tabs out). */
  const View = Schema.Struct({ ...Listed.fields, self: Schema.Struct({ participant: Schema.String, session: Schema.String }) })
  const decodeView = Schema.decodeUnknownOption(View)
  const decodeListed = Schema.decodeUnknownOption(Listed)
  const State = Schema.Struct({
    session: Schema.String,
    open: Schema.Boolean,
    hidden: Schema.Boolean,
    view: Schema.NullOr(Listed),
    /** The viewer's participant, from the first heartbeat's answer; until then nobody is known. */
    self: Schema.NullOr(Schema.String),
    /** Whether the caller shares where it is; null until `presence.visibility` answers. */
    shareWhere: Schema.NullOr(Schema.Boolean),
    error: Schema.NullOr(Schema.String),
  })

  /**
   * Where this tab is, read from the timeline it draws: the topmost message whose bottom passed the scroller's top, as
   * its message id. Only while the tab is visible, so a hidden tab publishes nothing (the chip leaves anyway). Read once
   * per heartbeat rather than per scroll event: a heartbeat is what carries it, and a change is what announces itself.
   */
  const focusOf = () => {
    const page = globalThis.document
    if (page === undefined || page.visibilityState !== 'visible') return { panel: 'thread', anchor: null }
    const scroller = [...page.querySelectorAll('[id^="thread-scroll"]')].find(element => element.getClientRects().length > 0)
    if (scroller === undefined) return { panel: 'thread', anchor: null }
    // A thread in Replay mode is where its playhead is: a follower's replay moves there (the thread panel's `data-replay-at`).
    const playhead = scroller.closest('[data-thread-panel]')?.querySelector('[data-replay-at]')?.getAttribute('data-replay-at') ?? ''
    if (playhead !== '') return { panel: 'replay', anchor: playhead }
    const top = scroller.getBoundingClientRect().top
    const row = [...scroller.querySelectorAll('[data-message-id]')].find(element => element.getBoundingClientRect().bottom > top + 1)
    const anchor = row?.getAttribute('data-message-id') ?? null
    return { panel: 'thread', anchor: anchor === '' ? null : anchor }
  }

  /** A heartbeat after `delayMillis`: `{ view }`, or the error the chip carries as its title. */
  const watch = (threadId, session, delayMillis) =>
    Effect.andThen(
      Effect.sleep(delayMillis),
      Effect.match(api.invoke('presence.watch', { thread: threadId, via: 'web', session, focus: focusOf() }), {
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
   * The thread's view each time it changes (`presence.changed`). A page that cannot follow it, or a stream that fails,
   * ends quietly: the heartbeat still answers the view every `heartbeatMillis`.
   */
  const changes = threadId =>
    api.stream('presence.changed', { thread: threadId }).pipe(
      api.Stream.map(element => decodeListed(element)),
      api.Stream.filter(listed => listed._tag === 'Some'),
      api.Stream.map(listed => listed.value),
      api.Stream.catch(() => api.Stream.empty),
    )

  /** Whether the caller shares where it is, so the switch starts from the server's answer, not a guess. */
  const readVisibility = () =>
    Effect.match(api.invoke('presence.visibility', {}), {
      onSuccess: output => (output?.where === false ? { shareWhere: false } : { shareWhere: true }),
      onFailure: () => ({ shareWhere: null }),
    })

  const setVisibility = where =>
    Effect.match(api.invoke('presence.setVisibility', { where }), {
      onSuccess: () => ({ shareWhere: where, error: null }),
      onFailure: error => ({ error: `${error?.message ?? 'Presence could not be changed'}. Reopen the thread to retry.` }),
    })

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

  const started = () => ({ session: newSession(), open: false, hidden: false, view: null, self: null, shareWhere: null, error: null })

  const transition = (state, message) => {
    switch (message._tag) {
      case 'ListOpened':
        return { state: { ...state, open: true }, run: state.shareWhere === null ? [{ _tag: 'ReadVisibility' }] : [] }
      case 'ReadVisibility':
        return { state: { ...state, shareWhere: message.shareWhere }, run: [] }
      case 'ToggledVisibility':
        return { state, run: [{ _tag: 'SetVisibility', where: state.shareWhere !== true }] }
      case 'VisibilitySet':
        return { state: { ...state, shareWhere: message.shareWhere, error: message.error }, run: [] }
      case 'ListClosed':
        return { state: { ...state, open: false }, run: [] }
      case 'Seen':
        // A heartbeat that landed after the tab was hidden renewed the lease: leave again, schedule nothing.
        if (state.hidden) return { state, run: [{ _tag: 'Leave' }] }
        return {
          state: { ...state, view: message.view, self: message.view.self.participant, error: null },
          run: [{ _tag: 'Watch', delayMillis: message.view.heartbeatMillis }],
        }
      case 'Changed':
        return { state: state.hidden ? state : { ...state, view: message.view }, run: [] }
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
      case 'VisibilityFailed':
        return { state: { ...state, error: message.error }, run: [] }
      case 'Left':
        return { state, run: [] }
    }
  }

  return { View, Listed, State, watch, leave, changes, visibility, readVisibility, setVisibility, started, transition }
}

const messageFields = (Schema, View, Listed) => ({
  ListOpened: {},
  ListClosed: {},
  Seen: { view: View },
  Changed: { view: Listed },
  Failed: { error: Schema.String },
  Hidden: {},
  Shown: {},
  Left: {},
  ReadVisibility: { shareWhere: Schema.NullOr(Schema.Boolean) },
  ToggledVisibility: {},
  VisibilitySet: { shareWhere: Schema.Boolean, error: Schema.NullOr(Schema.String) },
  VisibilityFailed: { error: Schema.String },
  PressedFollow: { participant: Schema.String, name: Schema.String },
})

/**
 * A message as a reader names it: its place among the messages this page draws (`message 3`), counted once however many
 * rows it has. One the page does not draw (scrolled out of the loaded history) is `an earlier message`: an id is never
 * words (Google Docs and Figma name a place, never a key).
 */
const messagePlace = anchor => {
  const page = globalThis.document
  const ids =
    page === undefined
      ? []
      : [...new Set([...page.querySelectorAll('[id^="thread-scroll"] [data-message-id]')].map(row => row.getAttribute('data-message-id')))]
  const index = ids.indexOf(anchor)
  return index === -1 ? 'an earlier message' : `message ${index + 1}`
}

/** Where a watcher is, as words: `message 3` in the thread panel, `<panel> · <anchor>` anywhere else. */
const whereOf = watcher => {
  const focus = watcher.focus
  if (focus === null || focus === undefined) return ''
  if (focus.panel === 'thread') return focus.anchor === null ? '' : messagePlace(focus.anchor)
  if (focus.panel === 'replay') return 'replaying'
  return focus.anchor === null ? focus.panel : `${focus.panel} · ${focus.anchor}`
}

const effectUi = api => {
  const { Schema, Effect } = api
  const { View, Listed, State, watch, leave, changes, visibility, readVisibility, setVisibility, started, transition } = presence(api)
  const Message = api.ui.UiSchema.TaggedEnum(messageFields(Schema, View, Listed))
  // `RunCommand` is the page's island event (`IslandEvents`): the shell owns following, the chip only asks for it.
  const Events = api.ui.UiSchema.TaggedEnum({ RunCommand: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) } })

  class Watch extends api.ui.Command.Service()('presence/Watch', { args: { session: Schema.String, delayMillis: Schema.Number }, success: Message }) {}
  class Leave extends api.ui.Command.Service()('presence/Leave', { args: { session: Schema.String }, success: Message }) {}
  class AwaitVisibility extends api.ui.Command.Service()('presence/AwaitVisibility', { args: { hidden: Schema.Boolean }, success: Message }) {}
  class ReadVisibility extends api.ui.Command.Service()('presence/ReadVisibility', { args: {}, success: Message }) {}
  class SetVisibility extends api.ui.Command.Service()('presence/SetVisibility', { args: { where: Schema.Boolean }, success: Message }) {}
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
    ReadVisibility.toLayer(Effect.succeed(() => Effect.map(readVisibility(), answer => Message.ReadVisibility({ shareWhere: answer.shareWhere })))),
    SetVisibility.toLayer(
      Effect.succeed(({ where }) =>
        Effect.map(setVisibility(where), answer =>
          answer.shareWhere !== undefined
            ? Message.VisibilitySet({ shareWhere: answer.shareWhere, error: null })
            : Message.VisibilityFailed({ error: answer.error }),
        ),
      ),
    ),
  ]
  const commandOf = (session, run) =>
    run._tag === 'Watch'
      ? Watch.make({ session, delayMillis: run.delayMillis })
      : run._tag === 'Leave'
        ? Leave.make({ session })
        : run._tag === 'ReadVisibility'
          ? ReadVisibility.make({})
          : run._tag === 'SetVisibility'
            ? SetVisibility.make({ where: run.where })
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
    update: {
      ListOpened: step,
      ListClosed: step,
      Seen: step,
      Changed: step,
      Failed: step,
      Hidden: step,
      Shown: step,
      Left: step,
      ReadVisibility: step,
      ToggledVisibility: step,
      VisibilitySet: step,
      VisibilityFailed: step,
      // A row follows its person or agent run (M2): the shell tracks where it is, so the list closes to show it.
      PressedFollow: ($, { participant, name }) =>
        $.set({ ...$.model, open: false }).emit(Events.RunCommand({ command: 'presence.follow', input: { participant, name } })),
    },
    // A hidden tab left the thread: it follows nothing until it is shown again.
    subscriptions: $ =>
      $.model.hidden
        ? []
        : [
            api.ui.Subscription.make(
              'presence-changes',
              api.Stream.unwrap(api.params.use(params => Effect.succeed(changes(params.threadId ?? '')))).pipe(
                api.Stream.map(view => Message.Changed({ view })),
              ),
            ),
          ],
    view: (h, state) => {
      if (state.error !== null) return h.span.attr('data-presence', 'error').attr('role', 'status').attr('data-tip', state.error)
      // Until the first heartbeat answers nobody is known, not nobody watching (golden rule 19).
      if (state.view === null || state.self === null) return h.span.attr('data-presence', 'reading')
      const others = othersOf(state.view, state.self)
      if (others.length === 0) return h.span.attr('data-presence', 'alone')
      const people = distinct(others)
      const count = `${state.view.watching} watching`
      // The title names where each person is (Figma and Linear avatars on the object), so the chip says what they see.
      const names = people.map(watcher => (whereOf(watcher) === '' ? labelOf(watcher) : `${labelOf(watcher)} · ${whereOf(watcher)}`)).join(', ')
      const list = () =>
        h.div.style(listStyle).children(
          h.ul
            .attr('aria-label', 'Watching this thread')
            .style({ listStyle: 'none', margin: '0', padding: '0' })
            .children(
              ...others.map(watcher =>
                h.li
                  .key(`${watcher.participant}:${watcher.via}`)
                  .attr('data-kind', watcher.kind)
                  .children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-follow', watcher.participant)
                      .attr('aria-label', `Follow ${labelOf(watcher)}`)
                      .style({ ...rowStyle(watcher.stale), ...followStyle })
                      .on('click', Message.PressedFollow({ participant: watcher.participant, name: labelOf(watcher) }))
                      .children(
                        h.span
                          .attr('aria-hidden', 'true')
                          .style({ ...avatarStyle(watcher.stale), marginLeft: '0' })
                          .children(initials(watcher)),
                        h.span
                          .style({ flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' })
                          .children(whereOf(watcher) === '' ? labelOf(watcher) : `${labelOf(watcher)} · ${whereOf(watcher)}`),
                        h.span
                          .style({ color: 'var(--mao-color-fg-muted)' })
                          .children([watcher.kind, watcher.via, watcher.stale ? `away ${age(watcher.ageMillis)}` : ''].filter(Boolean).join(' · ')),
                      ),
                  ),
              ),
              // "Hide where I am" is the caller's own server-side preference, so it holds across tabs and devices; the
              // avatar stays, only the place goes (P1). A person who hides it still shows as watching.
              ...(state.shareWhere === null
                ? []
                : [
                    h.li
                      .key('presence-visibility')
                      .attr('data-part', 'presence-visibility')
                      .style({ ...rowStyle(false), borderTop: '1px solid var(--mao-color-border)', marginTop: '4px' })
                      .children(
                        h.label.style({ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '44px', width: '100%', cursor: 'pointer' }).children(
                          h.input
                            .attr('type', 'checkbox')
                            .attr('id', 'presence-share-where')
                            .attr('role', 'switch')
                            .attr('aria-checked', state.shareWhere ? 'false' : 'true')
                            .attr('checked', state.shareWhere ? undefined : 'true')
                            .on('change', Message.ToggledVisibility())
                            .style({ margin: '0' }),
                          h.span.children('Hide where I am'),
                        ),
                      ),
                  ]),
            ),
        )
      // The kit's Popover, the page's one popover contract (golden rule 15): a press on the chip, outside it or Escape asks
      // to close, and the focus goes back to the chip.
      return h.div
        .attr('data-presence', 'watching')
        .style({ display: 'inline-flex' })
        .children(
          api.kit.Popover(h, {
            key: 'presence-list',
            props: { open: state.open, id: 'presence-list', triggerId: 'presence-chip', side: 'bottom', align: 'end', sideOffset: 4, collisionPadding: 8 },
            onEmit: {
              RequestedOpen: () => Message.ListOpened(),
              RequestedClose: () => Message.ListClosed(),
              Settled: () => undefined,
            },
            view: popover => {
              const portal = popover.portal(h.dialog.style(floatingStyle))
              return h.span.style({ display: 'inline-flex' }).children(
                popover.trigger({
                  element: h.button
                    .attr('id', 'presence-chip')
                    .attr('aria-label', `${count}: ${names}`)
                    .attr('data-tip', names)
                    .attr('data-tip-side', 'bottom')
                    .style(chipStyle)
                    .children(
                      h.span
                        .attr('aria-hidden', 'true')
                        .style({ display: 'inline-flex', paddingLeft: '6px' })
                        .children(
                          ...people.slice(0, 3).map(watcher => h.span.key(watcher.participant).style(avatarStyle(watcher.stale)).children(initials(watcher))),
                        ),
                      ...(people.length > 3 ? [h.span.attr('aria-hidden', 'true').children(`+${people.length - 3}`)] : []),
                      // A phone's header folds the words: the avatars and the button's label still say who watches.
                      h.span.attr('data-header-chip-label', '').children(count),
                    ),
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
