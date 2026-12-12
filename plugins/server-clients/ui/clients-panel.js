// The Clients panel ("server-clients.clients"): one row per device that spoke to this installation's server, the way
// GitHub's Sessions, Google's "Your devices" and Tailscale's Machines list them. Devices connected now come first, with
// what each one does in the threads it holds open; devices seen before follow, newest first, each session folded into
// the row's count until the row is expanded. It asks server.clients on a timer, re-reads server.history when a session
// closes, and stops asking when the caller's token lacks @admin or this process serves no server, saying how to recover.
export default api => effectUi(api)

/** One in-memory query on the server per tick. */
const pollMillis = 5_000
/** The most `server.history` answers: enough to fold a day of a reconnecting browser into its device. */
const historyLimit = 200
/** Sessions an expanded device lists, newest first. */
const sessionsShown = 50
const denied = 'Add "@admin" to server.expose for this token, or run notre server clients on the server.'

/** The answer's shapes, the two calls, and what each message does: `{ state, run }`, `run` the calls to start. */
const sessionsOf = api => {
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
  const Participant = Schema.Struct({ id: Schema.String, kind: Schema.String, installation: Schema.NullOr(Schema.String) })
  const Session = Schema.Struct({
    id: Schema.String,
    transport: Schema.String,
    participant: Participant,
    via: Schema.String,
    client: Schema.NullOr(ClientIdentity),
    /** The name it gave itself on this server (`clients.rename`), shown before what the client reports. */
    name: Schema.optional(Schema.NullOr(Schema.String)),
    remoteAddress: Schema.NullOr(Schema.String),
    remote: Schema.Boolean,
    openedAt: Schema.Number,
    lastSeenAt: Schema.Number,
    closedAt: Schema.NullOr(Schema.Number),
    calls: Schema.Number,
    inFlight: Schema.Array(Call),
    self: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
  })
  const HistorySession = Schema.Struct({
    id: Schema.String,
    transport: Schema.String,
    participant: Participant,
    via: Schema.String,
    client: Schema.NullOr(ClientIdentity),
    remoteAddress: Schema.NullOr(Schema.String),
    remote: Schema.Boolean,
    openedAt: Schema.Number,
    lastSeenAt: Schema.Number,
    closedAt: Schema.NullOr(Schema.Number),
    calls: Schema.Number,
  })
  const View = Schema.Struct({
    serving: Schema.Boolean,
    hint: Schema.NullOr(Schema.String),
    clients: Schema.Array(Session),
    remote: Schema.Number,
    activeTurns: Schema.Number,
    threadTitles: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  })
  const History = Schema.Struct({ sessions: Schema.Array(HistorySession) })
  const decodeView = Schema.decodeUnknownOption(View)
  const decodeHistory = Schema.decodeUnknownOption(History)

  const State = Schema.Struct({
    live: Schema.NullOr(View),
    history: Schema.NullOr(Schema.Array(HistorySession)),
    error: Schema.NullOr(Schema.String),
    /** Device keys whose sessions this instance lists. */
    expanded: Schema.Array(Schema.String),
    /** The device whose Revoke… waits for its confirm, or null. */
    confirming: Schema.NullOr(Schema.String),
    /** A disconnect or revoke is on its way: the buttons wait for it. */
    busy: Schema.Boolean,
    /** What the last disconnect or revoke did, or why it did not. */
    notice: Schema.NullOr(Schema.String),
  })

  const failureOf = error => {
    if (typeof error === 'object' && error !== null && '_tag' in error && error._tag === 'OperationDenied') return denied
    const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error)
    return `${message}. Try again, or run notre server clients in a terminal on the server.`
  }

  /** One ask of server.clients, shared by the first load and each poll: the answer, or the sentence to show. */
  const askLive = () =>
    Effect.match(api.invoke('server.clients', {}), {
      onSuccess: output => {
        const view = decodeView(output)
        return view._tag === 'Some' ? { view: view.value } : { failed: 'The server answered an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ failed: failureOf(error) }),
    })

  /** One ask of server.history for the History tab: the rows past sessions left, or the sentence to show. */
  const askHistory = () =>
    Effect.match(api.invoke('server.history', { limit: historyLimit }), {
      onSuccess: output => {
        const history = decodeHistory(output)
        return history._tag === 'Some' ? { sessions: history.value.sessions } : { failed: 'The history answered an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ failed: failureOf(error) }),
    })

  const age = millis => {
    const seconds = Math.max(0, Math.round(millis / 1000))
    return seconds < 60
      ? `${seconds}s`
      : seconds < 3_600
        ? `${Math.floor(seconds / 60)}m`
        : seconds < 86_400
          ? `${Math.floor(seconds / 3_600)}h`
          : `${Math.floor(seconds / 86_400)}d`
  }
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

  const started = () => ({ live: null, history: null, error: null, expanded: [], confirming: null, busy: false, notice: null })

  const reasonOf = error =>
    typeof error === 'object' && error !== null && 'message' in error
      ? `${String(error.message)}${'hint' in error && typeof error.hint === 'string' ? `. ${error.hint}` : ''}`
      : failureOf(error)

  /** Ends each listed session; the notice says how many closed, or the first refusal in the person's words. */
  const disconnect = sessionIds =>
    Effect.match(
      Effect.forEach(sessionIds, session => api.invoke('clients.disconnect', { session }), { discard: true }),
      {
        onSuccess: () => ({ notice: sessionIds.length === 1 ? 'Disconnected.' : `Disconnected ${sessionIds.length} connections.` }),
        onFailure: error => ({ notice: reasonOf(error) }),
      },
    )

  /**
   * Revokes the credential behind one session, a paired device or a browser login: it is refused from now on and its
   * sessions close. `self` is the person's explicit confirm that this very browser signs out.
   */
  const revoke = (session, self) =>
    Effect.match(api.invoke('clients.revoke', self ? { session, confirm: true, self: true } : { session, confirm: true }), {
      onSuccess: answer =>
        answer?.kind === 'login'
          ? { notice: 'Login revoked. Sign in again with a link from notre web login.' }
          : { notice: 'Device revoked. Pair it again to let it back in.' },
      onFailure: error => ({ notice: reasonOf(error) }),
    })

  /**
   * Opening the panel is reading the "new device" notices its rail badge counts: they are marked read here, so the
   * badge clears the way an inbox row does. Nothing happens without the inbox plugin.
   */
  const markNewDevicesRead = () =>
    api.invoke('inbox.list', { kind: 'server-clients.new', limit: 100 }).pipe(
      Effect.flatMap(answer => {
        const ids = Array.isArray(answer?.items) ? answer.items.flatMap(item => (typeof item?.id === 'string' ? [item.id] : [])) : []
        return ids.length === 0 ? Effect.void : api.invoke('inbox.markRead', { ids })
      }),
      Effect.ignore,
    )

  const messageFields = {
    Seen: { view: View },
    HistorySeen: { sessions: Schema.Array(HistorySession) },
    Failed: { message: Schema.String },
    Refreshed: {},
    Toggled: { device: Schema.String },
    DisconnectClicked: { sessions: Schema.Array(Schema.String) },
    RevokeClicked: { device: Schema.String },
    RevokeCancelled: {},
    RevokeConfirmed: { session: Schema.String, self: Schema.Boolean },
    Acted: { notice: Schema.String },
    Noted: {},
  }

  const liveIds = view => new Set(view === null ? [] : view.clients.map(session => session.id))

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Seen': {
        // A session that closed since the last answer left a history row: read it so the device's count follows.
        const before = liveIds(state.live)
        const now = liveIds(message.view)
        const closed = state.live !== null && [...before].some(id => !now.has(id))
        return {
          state: { ...state, live: message.view, error: null },
          run: [...(message.view.serving ? [{ _tag: 'Poll', delayMillis: pollMillis }] : []), ...(closed ? [{ _tag: 'History' }] : [])],
        }
      }
      case 'HistorySeen':
        return { state: { ...state, history: message.sessions, error: null }, run: [] }
      case 'Failed':
        return { state: { ...state, error: message.message }, run: [] }
      case 'Refreshed':
        return { state: { ...state, error: null }, run: [{ _tag: 'Live' }, { _tag: 'History' }] }
      case 'DisconnectClicked':
        return state.busy ? { state, run: [] } : { state: { ...state, busy: true, notice: null }, run: [{ _tag: 'Disconnect', sessions: message.sessions }] }
      case 'RevokeClicked':
        return { state: { ...state, confirming: message.device, notice: null }, run: [] }
      case 'RevokeCancelled':
        return { state: { ...state, confirming: null }, run: [] }
      case 'RevokeConfirmed':
        return state.busy ? { state, run: [] } : { state: { ...state, busy: true }, run: [{ _tag: 'Revoke', session: message.session, self: message.self }] }
      case 'Acted':
        return { state: { ...state, busy: false, confirming: null, notice: message.notice }, run: [{ _tag: 'Live' }, { _tag: 'History' }] }
      case 'Noted':
        return { state, run: [] }
      case 'Toggled': {
        const open = state.expanded.includes(message.device)
        return {
          state: { ...state, expanded: open ? state.expanded.filter(key => key !== message.device) : [...state.expanded, message.device] },
          run: [],
        }
      }
    }
  }

  return { State, askLive, askHistory, started, transition, messageFields, age, plural, disconnect, revoke, markNewDevicesRead }
}

/** `MacIntel` → `Mac`: the friendly device name Google's device list shows, from what a browser reports. */
const platformName = platform => {
  if (platform === undefined || platform === '') return ''
  if (/iphone/iu.test(platform)) return 'iPhone'
  if (/ipad/iu.test(platform)) return 'iPad'
  if (/^mac|darwin/iu.test(platform)) return 'Mac'
  if (/^win/iu.test(platform)) return 'Windows'
  if (/android/iu.test(platform)) return 'Android'
  if (/linux/iu.test(platform)) return 'Linux'
  return platform
}

/**
 * An address a person should look at twice: neither loopback, a private LAN range, the tailnet's 100.64.0.0/10 nor a
 * relay channel. Tailscale's admin shows these the same way, as the one detail in another colour.
 */
const unexpectedAddress = address => {
  if (address === null || address.startsWith('relay:')) return false
  if (address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.')) return false
  const ip = address.replace(/^::ffff:/u, '')
  const [a, b] = ip.split('.').map(Number)
  if (Number.isNaN(a) || Number.isNaN(b)) return !/^f[cd]|^fe80/iu.test(ip)
  return !(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127))
}

const shortId = id => id.slice(0, 8)

/** One device: the sessions that share who, which client, from which machine. Keyed so a reconnect lands on the same row. */
const deviceKeyOf = session =>
  [
    session.participant.id,
    session.client?.kind ?? session.transport,
    session.client?.name ?? '',
    platformName(session.client?.platform),
    session.client?.host ?? session.remoteAddress ?? '',
  ].join('|')

/**
 * Folds the live answer and the history rows into devices: live sessions win over their own history row, devices with a
 * live session come first (the one holding this page on top), the rest newest first.
 */
const devicesOf = (live, history) => {
  const liveSessions = live === null ? [] : live.clients
  const known = new Set(liveSessions.map(session => session.id))
  const past = (history ?? []).filter(session => !known.has(session.id))
  const devices = new Map()
  for (const session of [
    ...liveSessions.map(session => ({ ...session, live: true })),
    ...past.map(session => ({ ...session, live: false, inFlight: [], self: false })),
  ]) {
    const key = deviceKeyOf(session)
    const device = devices.get(key) ?? { key, sample: session, sessions: [] }
    device.sessions.push(session)
    devices.set(key, device)
  }
  const lastOf = session => session.closedAt ?? session.lastSeenAt
  return [...devices.values()]
    .map(device => {
      const sessions = device.sessions.toSorted((left, right) => right.openedAt - left.openedAt)
      const open = sessions.filter(session => session.live)
      return {
        key: device.key,
        sample: device.sample,
        sessions,
        open,
        live: open.length > 0,
        self: open.some(session => session.self),
        since: open.length === 0 ? null : Math.min(...open.map(session => session.openedAt)),
        lastSeen: Math.max(...sessions.map(lastOf)),
        calls: sessions.reduce((sum, session) => sum + session.calls, 0),
      }
    })
    .toSorted((left, right) => Number(right.live) - Number(left.live) || Number(right.self) - Number(left.self) || right.lastSeen - left.lastSeen)
}

/** What the open sessions of a device do: each thread they hold, by title, running a turn or watched; other streams counted. */
const activityOf = (device, titles) => {
  const calls = device.open.flatMap(session => session.inFlight)
  const ids = [...new Set(calls.flatMap(call => (call.thread === null ? [] : [call.thread])))]
  return {
    threads: ids.map(id => ({
      id,
      title: titles[id] || shortId(id),
      running: calls.some(call => call.thread === id && call.operation === 'agent.run'),
    })),
    others: calls.filter(call => call.thread === null).length,
  }
}

/**
 * What a person may do to a live device: disconnect its connections (never the one holding this page, which would only
 * dial again), and revoke the credential behind it: a paired device's, else a browser login's. The browser holding this
 * page revokes its own login only through a confirm that says it signs out. HTTP clients hold no connection to end.
 */
const actionsOf = device => {
  const connected = device.open.filter(session => session.transport !== 'http')
  const paired = device.open.find(session => session.via === 'device' && (session.remoteAddress ?? '').startsWith('relay:'))
  const login = device.open.find(session => session.login !== null)
  return {
    disconnect: device.self ? [] : connected.map(session => session.id),
    revoke:
      paired !== undefined
        ? { session: paired.id, kind: 'device', target: paired.remoteAddress.slice('relay:'.length), self: false }
        : login !== undefined
          ? { session: login.id, kind: 'login', target: login.login, self: device.self }
          : null,
  }
}

/** The words of a device row: a friendly name first, then who, where and how as the quiet line. */
const deviceText = (device, sessions) => {
  const session = device.sample
  // A client that never said what it is (a script over HTTP, an old `notre`) is named by how it connects.
  const client = session.client?.name ?? session.client?.kind ?? `${session.transport === 'http' ? 'HTTP' : session.transport} client`
  const platform = platformName(session.client?.platform)
  const host = session.client?.host
  return {
    name: session.name ?? (host !== undefined ? `${client} on ${host}` : platform !== '' ? `${client} on ${platform}` : client),
    who: session.participant.id === '' ? '' : `as ${session.participant.id}`,
    address: session.remoteAddress ?? 'unknown address',
    how: `${session.transport} via ${session.via}`,
    when: device.live ? `connected ${sessions.age(Date.now() - (device.since ?? Date.now()))}` : `last seen ${sessions.age(Date.now() - device.lastSeen)} ago`,
    count: device.live
      ? [
          device.open.length > 1 ? sessions.plural(device.open.length, 'connection', 'connections') : '',
          device.sessions.length > device.open.length
            ? sessions.plural(device.sessions.length - device.open.length, 'earlier session', 'earlier sessions')
            : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : `${sessions.plural(device.sessions.length, 'session', 'sessions')} · ${sessions.plural(device.calls, 'call', 'calls')}`,
  }
}

// The shared panel page (`@notrecode/web-plugin/panel`) drawn with the page's tokens: this module styles inline.
const rootStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '16px',
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '880px',
  minWidth: '0',
  margin: '0 auto',
  padding: '24px',
  color: 'var(--notre-color-fg)',
  font: 'inherit',
}
const headerStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' }
const headingStyle = { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '0', flex: '1 1 320px' }
const titleStyle = { margin: '0', fontSize: '20px', fontWeight: '600', lineHeight: '1.3', color: 'var(--notre-color-fg)' }
const subtitleStyle = { margin: '0', color: 'var(--notre-color-fg-muted)', fontSize: '13px' }
// An inline style has no media rule: 44 px under a 600 px wide viewport (a finger), the desktop height above it.
const touchHeight = desktop => `clamp(${desktop}px, calc(44px - (100vw - 599px) * 1000), 44px)`
const refreshStyle = {
  minHeight: touchHeight(32),
  padding: '0 12px',
  border: '1px solid var(--notre-color-border-strong)',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-bg-raised)',
  color: 'var(--notre-color-fg)',
  font: 'inherit',
  fontSize: '13px',
  fontWeight: '500',
  cursor: 'pointer',
}
const sectionStyle = { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '0' }
const sectionHeadStyle = { margin: '0', color: 'var(--notre-color-fg-muted)', fontSize: '12px', fontWeight: '600' }
const listStyle = {
  display: 'flex',
  flexDirection: 'column',
  margin: '0',
  padding: '0',
  listStyle: 'none',
  minWidth: '0',
  border: '1px solid var(--notre-color-border)',
  borderRadius: 'var(--notre-radius-lg, 6px)',
  background: 'var(--notre-color-bg-raised)',
  overflow: 'hidden',
}
// Tailscale's Machines row: a status dot, the name over one quiet line, the time on the right.
const rowStyle = first => ({
  display: 'grid',
  gridTemplateColumns: '8px minmax(0, 1fr) auto',
  columnGap: '12px',
  rowGap: '2px',
  alignItems: 'baseline',
  padding: '10px 16px',
  borderTop: first ? '0' : '1px solid var(--notre-color-border)',
  minWidth: '0',
})
const dotStyle = live => ({
  width: '8px',
  height: '8px',
  borderRadius: '50%',
  alignSelf: 'center',
  background: live ? 'var(--notre-color-success, var(--notre-color-accent))' : 'transparent',
  boxShadow: live ? 'none' : 'inset 0 0 0 1px var(--notre-color-fg-subtle)',
})
const nameStyle = { display: 'flex', alignItems: 'center', gap: '6px', minWidth: '0', fontWeight: '500', overflowWrap: 'anywhere' }
const badgeStyle = {
  flex: 'none',
  padding: '0 6px',
  borderRadius: 'var(--notre-radius-sm, 3px)',
  background: 'var(--notre-color-bg-active)',
  color: 'var(--notre-color-fg-muted)',
  fontSize: '11px',
  fontWeight: '500',
}
const whenStyle = { color: 'var(--notre-color-fg-subtle)', fontSize: '12px', whiteSpace: 'nowrap' }
const metaStyle = { gridColumn: '2 / 4', color: 'var(--notre-color-fg-muted)', fontSize: '12px', overflowWrap: 'anywhere' }
const warnStyle = { color: 'var(--notre-color-warning-ink, var(--notre-color-warning))' }
const wideStyle = { gridColumn: '2 / 4', minWidth: '0' }
const threadsStyle = { display: 'flex', flexDirection: 'column', margin: '2px 0 0', padding: '0', listStyle: 'none', minWidth: '0' }
const threadStyle = { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', fontSize: '12px', minHeight: '20px' }
const threadDotStyle = running => ({
  flex: 'none',
  width: '6px',
  height: '6px',
  borderRadius: '50%',
  background: running ? 'var(--notre-color-accent)' : 'var(--notre-color-fg-subtle)',
})
const threadTitleStyle = { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const threadStateStyle = { flex: 'none', color: 'var(--notre-color-fg-subtle)' }
const toggleStyle = {
  justifySelf: 'start',
  minHeight: touchHeight(28),
  margin: '0 -6px',
  padding: '0 6px',
  border: '0',
  borderRadius: 'var(--notre-radius-sm, 3px)',
  background: 'transparent',
  color: 'var(--notre-color-fg-muted)',
  font: 'inherit',
  fontSize: '12px',
  cursor: 'pointer',
}
const actionsStyle = { gridColumn: '2 / 4', display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }
const actionStyle = { ...refreshStyle, minHeight: touchHeight(28), padding: '0 10px', fontSize: '12px' }
const dangerActionStyle = { ...actionStyle, color: 'var(--notre-color-danger-ink)' }
// Host's End process confirm: one quiet danger strip under the row, its words on the left, Cancel and the act on the right.
const confirmStyle = {
  gridColumn: '1 / 4',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexWrap: 'wrap',
  gap: '8px',
  margin: '8px -16px -10px',
  padding: '8px 16px',
  borderTop: '1px solid var(--notre-color-border)',
  background: 'var(--notre-color-danger-subtle)',
  color: 'var(--notre-color-danger-ink)',
  fontSize: '13px',
}
const confirmTextStyle = { marginRight: 'auto', minWidth: '0', overflowWrap: 'anywhere' }
const confirmButtonStyle = {
  ...actionStyle,
  border: '1px solid var(--notre-color-danger, var(--notre-color-danger-ink))',
  background: 'var(--notre-color-danger, var(--notre-color-danger-ink))',
  color: 'var(--notre-color-bg)',
}
const sessionsStyle = {
  display: 'flex',
  flexDirection: 'column',
  margin: '4px 0 0',
  padding: '0 0 0 10px',
  listStyle: 'none',
  borderLeft: '1px solid var(--notre-color-border)',
}
const sessionStyle = { display: 'flex', flexWrap: 'wrap', gap: '0 8px', color: 'var(--notre-color-fg-muted)', fontSize: '12px', lineHeight: '20px' }
const noticeStyle = {
  margin: '0',
  padding: '32px 24px',
  border: '1px dashed var(--notre-color-border-strong)',
  borderRadius: 'var(--notre-radius-lg, 6px)',
  color: 'var(--notre-color-fg-muted)',
  textAlign: 'center',
  overflowWrap: 'anywhere',
}
const errorStyle = {
  margin: '0',
  padding: '10px 12px',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-danger-subtle)',
  color: 'var(--notre-color-danger-ink)',
  overflowWrap: 'anywhere',
}

const effectUi = api => {
  const { Schema, Effect } = api
  const sessions = sessionsOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(sessions.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({})

  class LoadLive extends api.ui.Command.Service()('server-clients/LoadLive', { args: {}, success: Message }) {}
  class LoadHistory extends api.ui.Command.Service()('server-clients/LoadHistory', { args: {}, success: Message }) {}
  class PollLive extends api.ui.Command.Service()('server-clients/PollLive', { args: { delayMillis: Schema.Number }, success: Message }) {}
  class Disconnect extends api.ui.Command.Service()('server-clients/Disconnect', { args: { sessions: Schema.Array(Schema.String) }, success: Message }) {}
  class Revoke extends api.ui.Command.Service()('server-clients/Revoke', { args: { session: Schema.String, self: Schema.Boolean }, success: Message }) {}
  class MarkNewDevicesRead extends api.ui.Command.Service()('server-clients/MarkNewDevicesRead', { args: {}, success: Message }) {}
  const seenOrFailed = answer => ('view' in answer ? Message.Seen({ view: answer.view }) : Message.Failed({ message: answer.failed }))
  const historyOrFailed = answer => ('sessions' in answer ? Message.HistorySeen({ sessions: answer.sessions }) : Message.Failed({ message: answer.failed }))
  const services = [
    LoadLive.toLayer(Effect.succeed(() => Effect.map(sessions.askLive(), seenOrFailed))),
    LoadHistory.toLayer(Effect.succeed(() => Effect.map(sessions.askHistory(), historyOrFailed))),
    PollLive.toLayer(Effect.succeed(({ delayMillis }) => Effect.andThen(Effect.sleep(delayMillis), Effect.map(sessions.askLive(), seenOrFailed)))),
    Disconnect.toLayer(Effect.succeed(({ sessions: ids }) => Effect.map(sessions.disconnect(ids), done => Message.Acted(done)))),
    Revoke.toLayer(Effect.succeed(({ session, self }) => Effect.map(sessions.revoke(session, self), done => Message.Acted(done)))),
    MarkNewDevicesRead.toLayer(Effect.succeed(() => Effect.as(sessions.markNewDevicesRead(), Message.Noted()))),
  ]
  const commandOf = run => {
    switch (run._tag) {
      case 'Poll':
        return PollLive.make({ delayMillis: run.delayMillis })
      case 'History':
        return LoadHistory.make()
      case 'Disconnect':
        return Disconnect.make({ sessions: run.sessions })
      case 'Revoke':
        return Revoke.make({ session: run.session, self: run.self })
      default:
        return LoadLive.make()
    }
  }
  const step = ($, message) => {
    const next = sessions.transition($.model, message)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const sessionLine = (h, session) =>
    h.li
      .key(session.id)
      .attr('data-server-session', session.id)
      .style(sessionStyle)
      .children(
        [
          `opened ${sessions.age(Date.now() - session.openedAt)} ago`,
          session.live ? 'open' : `lasted ${sessions.age((session.closedAt ?? session.lastSeenAt) - session.openedAt)}`,
          sessions.plural(session.calls, 'call', 'calls'),
        ].join(' · '),
      )

  const actionsRow = (h, device, state) => {
    const actions = actionsOf(device)
    if (!device.live || (actions.disconnect.length === 0 && actions.revoke === null)) return []
    const buttons = h.div.style(actionsStyle).children(
      ...(actions.disconnect.length === 0
        ? []
        : [
            h.button
              .attr('type', 'button')
              .attr('data-client-disconnect', '')
              .attr('data-tip', 'Close its connections now; it may connect again')
              .disabled(state.busy)
              .on('click', Message.DisconnectClicked({ sessions: actions.disconnect }))
              .style(actionStyle)
              .children('Disconnect'),
          ]),
      ...(actions.revoke === null
        ? []
        : [
            h.button
              .attr('type', 'button')
              .attr('data-client-revoke', '')
              .attr('aria-haspopup', 'dialog')
              .disabled(state.busy)
              .on('click', Message.RevokeClicked({ device: device.key }))
              .style(dangerActionStyle)
              .children('Revoke…'),
          ]),
    )
    if (actions.revoke === null || state.confirming !== device.key) return [buttons]
    const name = deviceText(device, sessions).name
    const revoke = actions.revoke
    const words =
      revoke.kind === 'device'
        ? { ask: `Revoke ${name} (${revoke.target})? Its token stops working and its sessions close; pair it again to restore access.`, act: 'Revoke device' }
        : revoke.self
          ? { ask: `${name} is the browser you are using: revoking its login signs it out here.`, act: 'Sign out this browser' }
          : {
              ask: `Revoke the login of ${name}? It signs it out and closes its sessions; a new link from notre web login lets it back in.`,
              act: 'Revoke login',
            }
    return [
      buttons,
      h.div
        .attr('role', 'alertdialog')
        .attr('aria-label', `Revoke ${name}?`)
        .attr('data-client-revoke-confirm', '')
        .style(confirmStyle)
        .children(
          h.span.style(confirmTextStyle).children(words.ask),
          h.button.attr('type', 'button').attr('data-client-revoke-cancel', '').on('click', Message.RevokeCancelled()).style(actionStyle).children('Cancel'),
          h.button
            .attr('type', 'button')
            .attr('data-client-revoke-button', '')
            .disabled(state.busy)
            .on('click', Message.RevokeConfirmed({ session: revoke.session, self: revoke.self }))
            .style(confirmButtonStyle)
            .children(words.act),
        ),
    ]
  }

  const deviceRow = (h, device, titles, state, index) => {
    const expanded = state.expanded
    const text = deviceText(device, sessions)
    const activity = activityOf(device, titles)
    const open = expanded.includes(device.key)
    const warn = unexpectedAddress(device.sample.remoteAddress)
    const shown = device.sessions.slice(0, sessionsShown)
    return h.li
      .key(device.key)
      .attr('data-server-device', device.key)
      .style(rowStyle(index === 0))
      .children(
        h.span.attr('aria-hidden', 'true').style(dotStyle(device.live)),
        h.span.style(nameStyle).children(h.span.children(text.name), ...(device.self ? [h.span.style(badgeStyle).children('This browser')] : [])),
        h.span.style(whenStyle).children(text.when),
        h.span
          .style(metaStyle)
          .children(
            ...(text.who === '' ? [] : [h.span.children(`${text.who} · `)]),
            (warn ? h.span.style(warnStyle).attr('data-address-warning', '').attr('data-tip', 'Not a private, tailnet or loopback address') : h.span).children(
              text.address,
            ),
            h.span.children(` · ${text.how}`),
          ),
        ...(activity.threads.length === 0 && activity.others === 0
          ? []
          : [
              h.div.style(wideStyle).children(
                h.ul
                  .attr('aria-label', 'Threads open')
                  .style(threadsStyle)
                  .children(
                    ...activity.threads.map(thread =>
                      h.li
                        .key(thread.id)
                        .attr('data-call-thread', thread.id)
                        .style(threadStyle)
                        .children(
                          h.span.attr('aria-hidden', 'true').style(threadDotStyle(thread.running)),
                          h.span.style(threadTitleStyle).attr('data-tip', thread.title).attr('data-tip-when', 'cut').children(thread.title),
                          h.span.style(threadStateStyle).children(thread.running ? 'Running a turn' : 'Watching'),
                        ),
                    ),
                    ...(activity.others === 0
                      ? []
                      : [
                          h.li
                            .style({ ...threadStyle, color: 'var(--notre-color-fg-subtle)' })
                            .children(sessions.plural(activity.others, 'live update', 'live updates')),
                        ]),
                  ),
              ),
            ]),
        ...(text.count === ''
          ? []
          : [
              h.div.style(wideStyle).children(
                h.button
                  .attr('type', 'button')
                  .attr('aria-expanded', open ? 'true' : 'false')
                  .on('click', Message.Toggled({ device: device.key }))
                  .style(toggleStyle)
                  .children(`${open ? '▾' : '▸'} ${text.count}`),
                ...(open
                  ? [
                      h.ul
                        .attr('aria-label', 'Sessions')
                        .style(sessionsStyle)
                        .children(
                          ...shown.map(session => sessionLine(h, session)),
                          ...(device.sessions.length > shown.length
                            ? [h.li.style(sessionStyle).children(`${device.sessions.length - shown.length} older · notre server history`)]
                            : []),
                        ),
                    ]
                  : []),
              ),
            ]),
        ...actionsRow(h, device, state),
      )
  }

  const group = (h, name, label, devices, titles, state) =>
    h.section
      .attr('data-device-group', name)
      .attr('aria-label', label)
      .style(sectionStyle)
      .children(
        h.h2.style(sectionHeadStyle).children(`${label} · ${devices.length}`),
        h.ul.style(listStyle).children(...devices.map((device, index) => deviceRow(h, device, titles, state, index))),
      )

  const Panel = api.html.Html.component({ name: 'ServerClientsPanel', model: sessions.State, message: Message, events: Events }).make({
    init: $ => $.set(sessions.started()).run(LoadLive.make(), LoadHistory.make(), MarkNewDevicesRead.make()),
    update: {
      Seen: step,
      HistorySeen: step,
      Failed: step,
      Refreshed: step,
      Toggled: step,
      DisconnectClicked: step,
      RevokeClicked: step,
      RevokeCancelled: step,
      RevokeConfirmed: step,
      Acted: step,
      Noted: step,
    },
    view: (h, state) => {
      const children = [
        h.header
          .attr('data-panel-header', '')
          .style(headerStyle)
          .children(
            h.div
              .style(headingStyle)
              .children(
                h.h1.style(titleStyle).children('Clients'),
                h.p.style(subtitleStyle).children('Devices connected to this installation\u2019s server, and the ones seen before.'),
              ),
            h.button.attr('type', 'button').on('click', Message.Refreshed()).style(refreshStyle).children('Refresh'),
          ),
      ]
      const root = () =>
        h.div
          .attr('data-server-clients-panel', '')
          .style(rootStyle)
          .children(...children)
      if (state.error !== null) {
        children.push(h.p.attr('role', 'status').attr('data-server-clients-state', 'error').style(errorStyle).children(state.error))
        return root()
      }
      const live = state.live
      if (live === null) {
        children.push(h.p.attr('role', 'status').style(noticeStyle).children('Loading clients…'))
        return root()
      }
      if (!live.serving && (state.history === null || state.history.length === 0)) {
        children.push(
          h.p
            .attr('role', 'status')
            .attr('data-server-clients-state', 'no-server')
            .style(noticeStyle)
            .children(live.hint ?? 'No server runs in this process.'),
        )
        return root()
      }
      const devices = devicesOf(live.serving ? live : null, state.history)
      const now = devices.filter(device => device.live)
      const before = devices.filter(device => !device.live)
      const titles = live.threadTitles ?? {}
      children.push(
        h.p
          .attr('data-server-clients-state', 'count')
          .style(subtitleStyle)
          .children(
            [
              live.serving ? `${sessions.plural(now.length, 'device', 'devices')} connected` : 'No server runs in this process',
              live.activeTurns > 0 ? `${sessions.plural(live.activeTurns, 'turn', 'turns')} running` : '',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
      )
      if (now.length === 0 && before.length === 0)
        children.push(h.p.attr('role', 'status').attr('data-server-clients-state', 'empty').style(noticeStyle).children('Nobody connected yet.'))
      if (state.notice !== null) children.push(h.p.attr('role', 'status').attr('data-client-action-notice', '').style(subtitleStyle).children(state.notice))
      if (now.length > 0) children.push(group(h, 'live', 'Connected now', now, titles, state))
      if (before.length > 0) children.push(group(h, 'recent', 'Seen before', before, titles, state))
      return root()
    },
  })

  return { component: Panel.pipe(api.ui.Component.provide(services)), events: Events }
}
