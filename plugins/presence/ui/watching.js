// Who else is here, in the thread header (owner round 40, after Figma, Zed and Google Docs): a stack of avatars in each
// person's profile colour, no "N watching" words. The stack and its "+N" are one button, as Linear's and Google Docs'
// avatar stacks are (owner round 52): one hit area, no separate caret. It opens the people list, with where each is and
// "Hide where I am"; pressing a row follows that person, the followed one wears a ring and a second press stops (the
// shell draws the follow frame). The slot passes { threadId }; the chip heartbeats presence.watch every heartbeatMillis the answer names, which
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

// An agent is named by its agent (D47): the server sends its configured name, never a generic "Agent".
const labelOf = watcher => watcher.agent?.name ?? watcher.name ?? watcher.participant.replace(/^run:/, 'agent ')
const isAgent = watcher => watcher.kind === 'agent'
/** Who a press follows: an agent by its run (`run:<id>`, Zed's follow), whether it heartbeats or is listed from its run. */
const followIdOf = watcher => (isAgent(watcher) && typeof watcher.runId === 'string' ? `run:${watcher.runId}` : watcher.participant)
/** What an agent is doing, in words (council round 40): a person sees the one waiting on them. */
const activityWords = { running: 'running', 'waiting-approval': 'waiting for approval' }
const activityOf = watcher => (isAgent(watcher) && watcher.activity !== null && watcher.activity !== undefined ? watcher.activity : null)
const withActivity = (text, watcher) => (activityOf(watcher) === null ? text : `${text} · ${activityWords[activityOf(watcher)] ?? activityOf(watcher)}`)
/**
 * Where an agent comes from (owner round 41), as presence answered it: the machine that runs it and the person whose
 * installation it works for (`you` for the reader's own). Both are words the server resolved, never an id; a part it
 * could not read is left out rather than guessed (`Unknown is not absent`).
 */
const originWords = watcher => {
  const origin = watcher.origin
  if (origin === null || origin === undefined) return ''
  const machine = typeof origin.machine === 'string' && origin.machine !== '' ? `on ${origin.machine}` : ''
  return [machine, typeof origin.owner === 'string' ? origin.owner : ''].filter(Boolean).join(' · ')
}
/** `notrecode` becomes `notrecode · on mac-1 · alex`: an agent’s name carries where it runs wherever presence names it. */
const withOrigin = (text, watcher) => {
  const words = originWords(watcher)
  return words === '' ? text : `${text} · ${words}`
}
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

/** A participant's palette entry (`participants` AvatarColor) as the page's colour: the cursors' and the frame's tints. */
const toneOf = color => (color === 'green' ? 'var(--notre-color-success)' : color === 'ink' ? 'var(--notre-color-fg)' : 'var(--notre-color-accent)')
/**
 * An agent's tone slot (0-5) as the agent directory paints it: the slot's colour on its tint. No chosen tone hashes its
 * id the way `AgentTones.of` (`plugins/agents/src/ui/agent-glyphs.ts`) does, so a square and the directory's tile agree.
 */
const agentToneOf = watcher => {
  const agent = watcher.agent
  if (agent === null || agent === undefined) return null
  if (Number.isInteger(agent.tone)) return agent.tone
  return [...agent.id].reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 9_973, 7) % 6
}
const agentPaint = tone => ({ fill: `var(--notre-color-agent-${tone + 1}-subtle)`, ink: `var(--notre-color-agent-${tone + 1})` })
const glyphStyle = { width: '14px', height: '14px', flex: 'none', backgroundColor: 'currentColor' }

// DSH's scale: 24 px tiles with 6 px corners (the Share sheet's), a 2 px page-coloured ring so an overlap reads, the
// person's colour as the fill. A colour not read yet is the quiet grey, never a guess.
const avatarStyle = ({ color, stale, first, followed, agent, tone = null }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  boxSizing: 'border-box',
  width: '24px',
  height: '24px',
  marginLeft: first ? '0' : '-6px',
  padding: '0',
  border: '2px solid var(--notre-color-bg)',
  // People are circles, agents 6 px squares (Figma, Docs, Linear; council round 40): the shape tells them apart at 24 px.
  borderRadius: agent ? 'var(--notre-radius-md, 6px)' : '999px',
  background: tone !== null ? agentPaint(tone).fill : color === null ? 'var(--notre-color-bg-hover)' : toneOf(color),
  color: tone !== null ? agentPaint(tone).ink : color === null ? 'var(--notre-color-fg-muted)' : 'var(--notre-color-bg)',
  font: 'inherit',
  fontSize: '10px',
  fontWeight: '600',
  lineHeight: '1',
  opacity: stale ? '0.5' : '1',
  position: 'relative',
  zIndex: followed ? '1' : '0',
  outline: followed ? `2px solid ${tone !== null ? agentPaint(tone).ink : color === null ? 'var(--notre-color-accent)' : toneOf(color)}` : 'none',
  outlineOffset: '1px',
})
// An agent's status on its square's corner: green while it runs, amber while a person must approve it.
const activityStyle = activity => ({
  position: 'absolute',
  right: '-3px',
  bottom: '-3px',
  width: '8px',
  height: '8px',
  borderRadius: '999px',
  border: '2px solid var(--notre-color-bg)',
  background: activity === 'waiting-approval' ? 'var(--notre-color-warning)' : 'var(--notre-color-success)',
})
// The stack is the header's ghost button (Linear's, Google Docs'): the tiles and "+N" in one 28 px face with the header
// buttons' corners and hover. The button around it is the hit area: 44 px tall on a phone, the face still 28 px.
const stackStyle = narrow => ({
  display: 'inline-flex',
  alignItems: 'center',
  boxSizing: 'border-box',
  height: narrow ? '44px' : '28px',
  padding: '0',
  border: '0',
  background: 'transparent',
  color: 'var(--notre-color-fg-muted)',
  font: 'inherit',
  fontSize: '12px',
  cursor: 'pointer',
})
const faceStyle = ({ lit, counted }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  boxSizing: 'border-box',
  height: '28px',
  padding: counted ? '0 6px 0 2px' : '0 2px',
  borderRadius: 'var(--notre-radius-md, 6px)',
  background: lit ? 'var(--notre-color-bg-hover)' : 'transparent',
  color: lit ? 'var(--notre-color-fg)' : 'var(--notre-color-fg-muted)',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  transition: 'background-color 100ms ease, color 100ms ease',
})
// The kit places it in the top layer under the chip: no pane clips it.
const listStyle = {
  boxSizing: 'border-box',
  margin: '0',
  boxShadow: 'var(--notre-elevation-popover)',
  width: 'min(320px, 92vw)',
  maxHeight: '60vh',
  overflow: 'auto',
  padding: '8px 12px',
  listStyle: 'none',
  border: '1px solid var(--notre-color-border)',
  borderRadius: 'var(--notre-radius-lg, 6px)',
  background: 'var(--notre-color-bg-raised)',
  color: 'var(--notre-color-fg)',
}
/** The kit's top-layer `dialog` and positioner draw nothing of their own: the list is the surface. */
const floatingStyle = { margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible' }
/** A row is the button that follows its watcher: the row's look, no button chrome, the whole width (Notion's avatar → jump). */
const followStyle = {
  width: '100%',
  padding: '0 6px',
  // The kit focuses the first row as the list opens: a quiet tint says where the keys are, not a heavy ring.
  outline: 'none',
  border: '0',
  borderRadius: 'var(--notre-radius-sm, 4px)',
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
    agent: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String, glyph: Schema.String, tone: Schema.NullOr(Schema.Number) })),
    ),
    runId: Schema.NullOr(Schema.String),
    focus: Schema.NullOr(Focus),
    ageMillis: Schema.Number,
    stale: Schema.Boolean,
    activity: Schema.optionalKey(Schema.NullOr(Schema.String)),
    following: Schema.optionalKey(Schema.NullOr(Schema.String)),
    /** The machine that runs an agent and the person whose installation it works for, as presence resolved them. */
    origin: Schema.optionalKey(Schema.NullOr(Schema.Struct({ machine: Schema.NullOr(Schema.String), owner: Schema.NullOr(Schema.String) }))),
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
    /** Each watcher's avatar colour, by participant, as `participants.resolve` named it; `asked` the ids already asked for. */
    colors: Schema.Record(Schema.String, Schema.String),
    asked: Schema.Array(Schema.String),
    /** Who the page follows (`''`: nobody), read from the page (`api.following`). */
    following: Schema.String,
    /** The phone width: the stack's hit area grows to 44 px. */
    narrow: Schema.Boolean,
    /** A pointer rests on the stack: its face lights as the header's buttons do. */
    hovered: Schema.Boolean,
    /** The list row that holds the focus, tinted instead of ringed. */
    focusedRow: Schema.String,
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
      // Who this page follows rides on each beat, so the person followed is told ("Bea is following you").
      Effect.match(api.invoke('presence.watch', { thread: threadId, via: 'web', session, focus: focusOf(), following: api.following.current() || null }), {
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

  const narrowNow = () => globalThis.matchMedia?.('(max-width: 767px)')?.matches === true
  const started = following => ({
    session: newSession(),
    open: false,
    hidden: false,
    view: null,
    self: null,
    shareWhere: null,
    error: null,
    colors: {},
    asked: [],
    following,
    narrow: narrowNow(),
    hovered: false,
    focusedRow: '',
  })

  /** The colours of the watchers named here; a profile with none, or a refused read, leaves the quiet grey. */
  const Profiles = Schema.Struct({ profiles: Schema.Array(Schema.Struct({ participant: Schema.String, color: Schema.String })) })
  const decodeProfiles = Schema.decodeUnknownOption(Profiles)
  const resolveColors = ids =>
    Effect.match(api.invoke('participants.resolve', { ids }), {
      onSuccess: output => {
        const profiles = decodeProfiles(output)
        return profiles._tag === 'Some' ? Object.fromEntries(profiles.value.profiles.map(profile => [profile.participant, profile.color])) : {}
      },
      onFailure: () => ({}),
    })

  /** Resolves with the next crossing of the phone width. Without `matchMedia` (a server render) it never resolves. */
  const width = narrow =>
    Effect.callback(resume => {
      const query = globalThis.matchMedia?.('(max-width: 767px)')
      if (query === undefined) return
      const onChange = () => {
        if (query.matches !== narrow) resume(Effect.succeed(query.matches))
      }
      query.addEventListener?.('change', onChange)
      return Effect.sync(() => query.removeEventListener?.('change', onChange))
    })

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

  return { View, Listed, State, watch, leave, changes, visibility, readVisibility, setVisibility, started, transition, resolveColors, width }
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
  /** `participants.resolve` named the watchers' colours (cobalt, green, ink). */
  Colored: { colors: Schema.Record(Schema.String, Schema.String) },
  /** The page started or stopped following someone (`''`: nobody). */
  FollowingChanged: { participant: Schema.String },
  /** The page crossed the phone width: the stack's hit area grows or shrinks. */
  WidthChanged: { narrow: Schema.Boolean },
  Hovered: { on: Schema.Boolean },
  /** The list row the keys are on (`''`: none): it wears the hover tint instead of a ring. */
  RowFocused: { row: Schema.String },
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
  const { View, Listed, State, watch, leave, changes, visibility, readVisibility, setVisibility, started, transition, resolveColors, width } = presence(api)
  const Message = api.ui.UiSchema.TaggedEnum(messageFields(Schema, View, Listed))
  // `RunCommand` is the page's island event (`IslandEvents`): the shell owns following, the chip only asks for it.
  const Events = api.ui.UiSchema.TaggedEnum({ RunCommand: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) } })

  class Watch extends api.ui.Command.Service()('presence/Watch', { args: { session: Schema.String, delayMillis: Schema.Number }, success: Message }) {}
  class Leave extends api.ui.Command.Service()('presence/Leave', { args: { session: Schema.String }, success: Message }) {}
  class AwaitVisibility extends api.ui.Command.Service()('presence/AwaitVisibility', { args: { hidden: Schema.Boolean }, success: Message }) {}
  class ReadVisibility extends api.ui.Command.Service()('presence/ReadVisibility', { args: {}, success: Message }) {}
  class SetVisibility extends api.ui.Command.Service()('presence/SetVisibility', { args: { where: Schema.Boolean }, success: Message }) {}
  class ResolveColors extends api.ui.Command.Service()('presence/ResolveColors', { args: { ids: Schema.Array(Schema.String) }, success: Message }) {}
  class AwaitWidth extends api.ui.Command.Service()('presence/AwaitWidth', { args: { narrow: Schema.Boolean }, success: Message }) {}
  /** One beat now, outside the heartbeat's chain: a follow started or stopped is told at once, and schedules nothing. */
  class Announce extends api.ui.Command.Service()('presence/Announce', { args: { session: Schema.String }, success: Message }) {}
  const services = [
    Announce.toLayer(
      Effect.succeed(({ session }) =>
        api.params.use(params =>
          Effect.map(watch(params.threadId ?? '', session, 0), seen =>
            'error' in seen
              ? Message.Failed({ error: seen.error })
              : Message.Changed({ view: { watching: seen.view.watching, watchers: seen.view.watchers, heartbeatMillis: seen.view.heartbeatMillis } }),
          ),
        ),
      ),
    ),
    ResolveColors.toLayer(Effect.succeed(({ ids }) => Effect.map(resolveColors(ids), colors => Message.Colored({ colors })))),
    AwaitWidth.toLayer(Effect.succeed(({ narrow }) => Effect.map(width(narrow), next => Message.WidthChanged({ narrow: next })))),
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

  /** A step after which a new face, from a heartbeat or a live change, asks once for its colour (the cursors' and the frame's). */
  const stepColored = ($, message) => {
    const next = transition($.model, message)
    const commands = next.run.map(run => commandOf(next.state.session, run))
    const { view, self, asked } = next.state
    const unasked =
      view === null || self === null
        ? []
        : distinct(othersOf(view, self))
            .map(watcher => watcher.participant)
            .filter(participant => !asked.includes(participant))
    if (unasked.length === 0) return $.set(next.state).run(...commands)
    return $.set({ ...next.state, asked: [...asked, ...unasked] }).run(...commands, ResolveColors.make({ ids: unasked }))
  }

  const Chip = api.html.Html.component({ name: 'Watching', model: State, message: Message, events: Events }).make({
    init: $ => {
      const state = started(api.following.current())
      return $.set(state).run(
        Watch.make({ session: state.session, delayMillis: 0 }),
        AwaitVisibility.make({ hidden: false }),
        AwaitWidth.make({ narrow: state.narrow }),
      )
    },
    update: {
      ListOpened: step,
      ListClosed: step,
      Seen: stepColored,
      Colored: ($, { colors }) => $.set({ ...$.model, colors: { ...$.model.colors, ...colors } }),
      FollowingChanged: ($, { participant }) =>
        $.model.hidden
          ? $.set({ ...$.model, following: participant })
          : $.set({ ...$.model, following: participant }).run(Announce.make({ session: $.model.session })),
      WidthChanged: ($, { narrow }) => $.set({ ...$.model, narrow, open: false }).run(AwaitWidth.make({ narrow })),
      Hovered: ($, { on }) => $.set({ ...$.model, hovered: on }),
      RowFocused: ($, { row }) => $.set({ ...$.model, focusedRow: row }),
      Changed: stepColored,
      Failed: step,
      Hidden: step,
      Shown: step,
      Left: step,
      ReadVisibility: step,
      ToggledVisibility: step,
      VisibilitySet: step,
      VisibilityFailed: step,
      // The followed one's press stops; any other follows them, in their colour for the frame.
      PressedFollow: ($, { participant, name }) => {
        const closed = $.set({ ...$.model, open: false })
        if ($.model.following === participant) return closed.emit(Events.RunCommand({ command: 'presence.unfollow', input: {} }))
        const color = $.model.colors[participant]
        return closed.emit(Events.RunCommand({ command: 'presence.follow', input: color === undefined ? { participant, name } : { participant, name, color } }))
      },
    },
    // A hidden tab left the thread: it follows nothing until it is shown again.
    subscriptions: $ => [
      // Who the page follows marks an avatar and turns its press into a stop (owner round 40).
      api.ui.Subscription.make(
        'following',
        api.following.switches(participant => Message.FollowingChanged({ participant })),
      ),
      ...($.model.hidden
        ? []
        : [
            api.ui.Subscription.make(
              'presence-changes',
              api.Stream.unwrap(api.params.use(params => Effect.succeed(changes(params.threadId ?? '')))).pipe(
                api.Stream.map(view => Message.Changed({ view })),
              ),
            ),
          ]),
    ],
    view: (h, state) => {
      if (state.error !== null) return h.span.attr('data-presence', 'error').attr('role', 'status').attr('data-tip', state.error)
      // Until the first heartbeat answers nobody is known, not nobody watching (golden rule 19).
      if (state.view === null || state.self === null) return h.span.attr('data-presence', 'reading')
      const others = othersOf(state.view, state.self)
      if (others.length === 0) return h.span.attr('data-presence', 'alone')
      const people = distinct(others)
      const count = `${state.view.watching} watching`
      // An agent is named with where it comes from (`notrecode · on mac-1 · alex`), then where it is in the thread.
      const named = watcher => withOrigin(labelOf(watcher), watcher)
      const placed = watcher => (whereOf(watcher) === '' ? named(watcher) : `${named(watcher)} · ${whereOf(watcher)}`)
      // The title names where each person is (Figma and Linear avatars on the object), so the list button says what they see.
      const names = people.map(placed).join(', ')
      const colorOf = watcher => state.colors[watcher.participant] ?? null
      const followed = watcher => state.following === followIdOf(watcher)
      const shown = people.slice(0, 3)
      const extra = people.length - shown.length
      // An agent wears its directory tile: its glyph, else its name's first letter (`agents` glyphTile); a person, initials.
      const glyphOf = watcher => {
        const glyph = watcher.agent?.glyph ?? ''
        const mask = glyph === '' ? undefined : api.kit.iconMasks[glyph]
        return mask === undefined ? null : h.span.class(mask).attr('data-part', 'glyph').attr('data-glyph', glyph).attr('aria-hidden', 'true').style(glyphStyle)
      }
      const face = watcher =>
        glyphOf(watcher) ?? (watcher.agent === null || watcher.agent === undefined ? initials(watcher) : watcher.agent.name.slice(0, 1).toUpperCase())
      const tile = (element, watcher, index) =>
        element
          .key(watcher.participant)
          .attr('data-watcher', followIdOf(watcher))
          .attr('data-color', colorOf(watcher) ?? '')
          .attr('data-shape', isAgent(watcher) ? 'square' : 'circle')
          .attr('data-tone', agentToneOf(watcher) === null ? undefined : String(agentToneOf(watcher)))
          .attr('data-activity', activityOf(watcher) ?? undefined)
          .style(
            avatarStyle({
              color: colorOf(watcher),
              stale: watcher.stale,
              first: index === 0,
              followed: followed(watcher),
              agent: isAgent(watcher),
              tone: agentToneOf(watcher),
            }),
          )
          .children(
            face(watcher),
            ...(activityOf(watcher) === null
              ? []
              : [
                  h.span
                    .attr('data-part', 'activity')
                    .attr('aria-hidden', 'true')
                    .style(activityStyle(activityOf(watcher))),
                ]),
          )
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
                      .attr('data-follow', followIdOf(watcher))
                      .attr('data-follow-control', '')
                      .attr('aria-pressed', followed(watcher) ? 'true' : 'false')
                      .attr('aria-label', withActivity(followed(watcher) ? `Stop following ${named(watcher)}` : `Follow ${named(watcher)}`, watcher))
                      .style({
                        ...rowStyle(watcher.stale),
                        ...followStyle,
                        background: state.focusedRow === followIdOf(watcher) ? 'var(--notre-color-bg-hover)' : 'transparent',
                      })
                      .on('focus', Message.RowFocused({ row: followIdOf(watcher) }))
                      .on('blur', Message.RowFocused({ row: '' }))
                      .on('click', Message.PressedFollow({ participant: followIdOf(watcher), name: named(watcher) }))
                      .children(
                        h.span
                          .attr('aria-hidden', 'true')
                          .style(
                            avatarStyle({
                              color: colorOf(watcher),
                              stale: false,
                              first: true,
                              followed: false,
                              agent: isAgent(watcher),
                              tone: agentToneOf(watcher),
                            }),
                          )
                          .children(face(watcher)),
                        h.span.style({ flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' }).children(placed(watcher)),
                        h.span
                          .style({ color: 'var(--notre-color-fg-muted)', fontSize: '12px', whiteSpace: 'nowrap' })
                          .children(
                            activityOf(watcher) !== null
                              ? (activityWords[activityOf(watcher)] ?? activityOf(watcher))
                              : [watcher.kind, watcher.via, watcher.stale ? `away ${age(watcher.ageMillis)}` : ''].filter(Boolean).join(' · '),
                          ),
                        // The row's own verb (Linear's and Figma's people lists): what a press does, at its end.
                        h.span
                          .attr('data-part', 'follow-verb')
                          .style({ color: followed(watcher) ? 'var(--notre-color-fg)' : 'var(--notre-color-fg-muted)', fontSize: '12px', whiteSpace: 'nowrap' })
                          .children(followed(watcher) ? 'Following' : 'Follow'),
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
                      .style({ ...rowStyle(false), borderTop: '1px solid var(--notre-color-border)', marginTop: '4px' })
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
      // The kit's Popover, the page's one popover contract (golden rule 15): a press on the list button, outside it or
      // Escape asks to close, and the focus goes back to the button.
      // Figma tells the person followed; so does the header, beside the avatars (owner round 40 council).
      // Any of a person's tabs may be the one following: read every session, then name each person once.
      const followers = distinct(others.filter(watcher => watcher.following === state.self))
      const followedBy =
        followers.length === 0
          ? []
          : [
              h.span
                .attr('data-presence', 'followed-by')
                .attr('role', 'status')
                .style({
                  marginRight: '6px',
                  color: 'var(--notre-color-fg-muted)',
                  fontSize: '12px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: state.narrow ? '120px' : '220px',
                })
                .children(`${followers.map(labelOf).join(', ')} ${followers.length === 1 ? 'is' : 'are'} following you`),
            ]
      return h.div
        .attr('data-presence', 'watching')
        .style({ display: 'inline-flex', alignItems: 'center' })
        .children(
          ...followedBy,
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
                    .attr('aria-expanded', state.open ? 'true' : 'false')
                    .style(stackStyle(state.narrow))
                    .on('pointerenter', Message.Hovered({ on: true }))
                    .on('pointerleave', Message.Hovered({ on: false }))
                    .children(
                      h.span
                        .attr('data-part', 'presence-face')
                        .style(faceStyle({ lit: state.open || state.hovered, counted: extra > 0 }))
                        .children(
                          h.span
                            .attr('data-presence', 'avatars')
                            .attr('aria-hidden', 'true')
                            .style({ display: 'inline-flex', alignItems: 'center' })
                            .children(
                              ...shown.map((watcher, index) => tile(h.span, watcher, index).attr('data-followed', followed(watcher) ? 'true' : undefined)),
                            ),
                          ...(extra > 0 ? [h.span.attr('data-part', 'presence-extra').attr('aria-hidden', 'true').children(`+${extra}`)] : []),
                        ),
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
