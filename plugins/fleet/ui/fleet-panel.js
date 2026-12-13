// The Fleet panel ("fleet.hosts"): every machine this coordinator knows, the way dshfiles' Hosts page and Tailscale's
// Machines list show them — one row per host with a status dot, its name, what it is, what it holds and when it was last
// seen — and, pressed open, the controls Buildkite's agent page and dshfiles' Edit host carry: the Auto weight, a pause
// for a while or until resumed, and a note. "Add a machine" issues an enrollment token and shows the one command to run
// on the other machine, with a countdown to the lifetime the coordinator enforces (its own default, not one this panel
// picks), and a fresh command once it runs out, the way GitHub's device-code page and Tailscale's auth-key dialog never
// leave an expired code on screen. Tailscale's "Edit machine name" and "Remove" become Name and Forget: Forget asks
// fleet.hostForget for its preview first and shows what goes before the person confirms, as Tailscale's remove dialog
// does. Every control is a fleet.hostSet, fleet.hostForget or fleet.enroll call, so the CLI and agents do the same.
export default api => effectUi(api)

const pollMillis = 5_000
const tickMillis = 1_000
const pauses = [
  { label: '1 hour', minutes: 60 },
  { label: '8 hours', minutes: 480 },
  { label: '1 day', minutes: 1_440 },
  { label: 'Until resumed', minutes: 0 },
]

const hostsOf = api => {
  const { Schema, Effect } = api
  const Host = Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    connected: Schema.Boolean,
    status: Schema.Literals(['online', 'busy', 'paused', 'draining', 'offline']),
    firstSeenAt: Schema.Number,
    lastSeenAt: Schema.Number,
    platform: Schema.String,
    arch: Schema.String,
    cpus: Schema.Number,
    slots: Schema.Number,
    outstanding: Schema.Number,
    threads: Schema.Array(Schema.String),
    freeDiskBytes: Schema.NullOr(Schema.Number),
    freeMemoryBytes: Schema.NullOr(Schema.Number),
    weight: Schema.Literals([1, 2, 4]),
    paused: Schema.Boolean,
    pausedUntil: Schema.NullOr(Schema.Number),
    note: Schema.String,
  })
  const Hosts = Schema.Struct({ hosts: Schema.Array(Host) })
  const Enrollment = Schema.Struct({ url: Schema.String, token: Schema.String, expiresInMs: Schema.Number })
  const Candidate = Schema.Struct({ name: Schema.String, address: Schema.String, os: Schema.String, online: Schema.Boolean, source: Schema.String })
  const Candidates = Schema.Struct({
    candidates: Schema.Array(Candidate),
    notes: Schema.Array(Schema.Struct({ source: Schema.String, message: Schema.String })),
  })
  const decodeCandidates = Schema.decodeUnknownOption(Candidates)
  const decodeHosts = Schema.decodeUnknownOption(Hosts)
  const decodeEnrollment = Schema.decodeUnknownOption(Enrollment)
  const decodeForget = Schema.decodeUnknownOption(Schema.Struct({ forgotten: Schema.Boolean, summary: Schema.String }))

  const State = Schema.Struct({
    hosts: Schema.NullOr(Schema.Array(Host)),
    error: Schema.NullOr(Schema.String),
    /** The host whose controls are open; one at a time, like a disclosure list. */
    open: Schema.NullOr(Schema.String),
    /** The note being edited for the open host. */
    draft: Schema.String,
    /** The name being edited for the open host. */
    nameDraft: Schema.String,
    /** What forgetting the open host would remove, as fleet.hostForget previewed it; null until Forget is pressed. */
    forget: Schema.NullOr(Schema.Struct({ host: Schema.String, summary: Schema.String })),
    join: Schema.NullOr(
      Schema.Struct({
        command: Schema.String,
        expiresAt: Schema.Number,
        copied: Schema.Boolean,
        /** The suggested machine being set up: the command then names it (`--id`). */
        machine: Schema.NullOr(Schema.String),
      }),
    ),
    /** What plugins found that could join (a tailnet's computers); null until read. */
    candidates: Schema.NullOr(Candidates),
    titles: Schema.Record(Schema.String, Schema.String),
    /** The clock the countdown reads, advanced once a second while a join command is shown. */
    now: Schema.Number,
    /** A fresh token was asked for because the shown one ran out; the answer replaces the command. */
    renewing: Schema.Boolean,
  })

  const messageOf = error => (typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error))
  const hintOf = error => (typeof error === 'object' && error !== null && 'hint' in error ? ` ${String(error.hint)}` : '')
  const failed = error => ({ failed: `${messageOf(error)}.${hintOf(error)}` })

  const askHosts = () =>
    Effect.match(api.invoke('fleet.hosts', {}), {
      onSuccess: output => {
        const decoded = decodeHosts(output)
        return decoded._tag === 'Some' ? { hosts: decoded.value.hosts } : { failed: 'The fleet answered an unexpected shape; reload the page.' }
      },
      onFailure: failed,
    })
  const setHost = input =>
    Effect.match(api.invoke('fleet.hostSet', input), {
      onSuccess: () => ({ changed: true }),
      onFailure: failed,
    })
  const forgetHost = input =>
    Effect.match(api.invoke('fleet.hostForget', input), {
      onSuccess: output => {
        const decoded = decodeForget(output)
        if (decoded._tag === 'None') return { failed: 'The fleet answered an unexpected shape; reload the page.' }
        return decoded.value.forgotten ? { changed: true } : { preview: decoded.value.summary }
      },
      onFailure: failed,
    })
  const enroll = () =>
    Effect.match(api.invoke('fleet.enroll', {}), {
      onSuccess: output => {
        const decoded = decodeEnrollment(output)
        return decoded._tag === 'Some'
          ? {
              command: `notre worker join ${decoded.value.url} --token ${decoded.value.token}`,
              expiresAt: Date.now() + decoded.value.expiresInMs,
              now: Date.now(),
            }
          : { failed: 'The coordinator answered an unexpected enrollment; reload the page.' }
      },
      onFailure: failed,
    })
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

  /** A failed read offers nothing: Add a machine still shows the command to run by hand. */
  const askCandidates = () =>
    Effect.match(api.invoke('fleet.candidates', {}), {
      onSuccess: output => {
        const decoded = decodeCandidates(output)
        return decoded._tag === 'Some' ? decoded.value : { candidates: [], notes: [] }
      },
      onFailure: () => ({ candidates: [], notes: [] }),
    })

  /** Best effort, as the portals chip copies: a page without a clipboard (plain HTTP on a LAN) leaves the command selectable. */
  const copy = text => {
    // oxlint-disable-next-line notrecode/no-secure-context-api -- guarded: a page without a secure context leaves the command selectable
    const clipboard = globalThis.navigator?.clipboard
    return clipboard === undefined
      ? Effect.succeed(false)
      : Effect.match(
          Effect.tryPromise(() => clipboard.writeText(text)),
          { onSuccess: () => true, onFailure: () => false },
        )
  }

  const started = () => ({
    hosts: null,
    error: null,
    open: null,
    draft: '',
    nameDraft: '',
    forget: null,
    join: null,
    candidates: null,
    titles: {},
    now: Date.now(),
    renewing: false,
  })

  const messageFields = {
    Seen: { hosts: Schema.Array(Host) },
    Titled: { titles: Schema.Record(Schema.String, Schema.String) },
    Failed: { message: Schema.String },
    Toggled: { host: Schema.String },
    Drafted: { text: Schema.String },
    NameDrafted: { text: Schema.String },
    NameSaved: { host: Schema.String },
    ForgetAsked: { host: Schema.String },
    ForgetPreviewed: { host: Schema.String, summary: Schema.String },
    ForgetConfirmed: { host: Schema.String },
    ForgetCancelled: {},
    Weighted: { host: Schema.String, weight: Schema.Literals([1, 2, 4]) },
    Paused: { host: Schema.String, minutes: Schema.Number },
    Resumed: { host: Schema.String },
    NoteSaved: { host: Schema.String },
    Changed: {},
    JoinAsked: {},
    JoinShown: { command: Schema.String, expiresAt: Schema.Number, now: Schema.Number },
    JoinClosed: {},
    Ticked: { now: Schema.Number },
    JoinCopyAsked: {},
    JoinCopied: { copied: Schema.Boolean },
    CandidatesSeen: { candidates: Candidates },
    SetUpAsked: { machine: Schema.NullOr(Schema.String) },
  }

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Seen': {
        const ids = [...new Set(message.hosts.flatMap(host => host.threads))].filter(id => !(id in state.titles))
        return {
          state: { ...state, hosts: message.hosts, error: null },
          run: [{ _tag: 'Poll' }, ...(ids.length === 0 ? [] : [{ _tag: 'Titles', ids }])],
        }
      }
      case 'Titled':
        return { state: { ...state, titles: { ...state.titles, ...message.titles } }, run: [] }
      case 'Failed':
        return { state: { ...state, error: message.message }, run: [] }
      case 'Toggled': {
        const open = state.open === message.host ? null : message.host
        const host = state.hosts?.find(candidate => candidate.id === message.host)
        return { state: { ...state, open, draft: host?.note ?? '', nameDraft: host?.name ?? '', forget: null }, run: [] }
      }
      case 'Drafted':
        return { state: { ...state, draft: message.text }, run: [] }
      case 'NameDrafted':
        return { state: { ...state, nameDraft: message.text }, run: [] }
      case 'NameSaved':
        return { state, run: [{ _tag: 'Set', input: { host: message.host, name: state.nameDraft.trim() } }] }
      case 'ForgetAsked':
        return { state: { ...state, forget: null }, run: [{ _tag: 'Forget', input: { host: message.host } }] }
      case 'ForgetPreviewed':
        return { state: { ...state, forget: { host: message.host, summary: message.summary }, error: null }, run: [] }
      case 'ForgetConfirmed':
        return { state: { ...state, forget: null, open: null }, run: [{ _tag: 'Forget', input: { host: message.host, confirm: true } }] }
      case 'ForgetCancelled':
        return { state: { ...state, forget: null }, run: [] }
      case 'Weighted':
        return { state, run: [{ _tag: 'Set', input: { host: message.host, weight: message.weight } }] }
      case 'Paused':
        return { state, run: [{ _tag: 'Set', input: { host: message.host, pauseMinutes: message.minutes } }] }
      case 'Resumed':
        return { state, run: [{ _tag: 'Set', input: { host: message.host, resume: true } }] }
      case 'NoteSaved':
        return { state, run: [{ _tag: 'Set', input: { host: message.host, note: state.draft.trim() } }] }
      case 'Changed':
        return { state: { ...state, error: null }, run: [{ _tag: 'Load' }] }
      case 'JoinAsked':
        return { state, run: [{ _tag: 'Enroll' }, { _tag: 'Candidates' }] }
      case 'CandidatesSeen':
        return { state: { ...state, candidates: message.candidates }, run: [] }
      case 'SetUpAsked':
        return { state: state.join === null ? state : { ...state, join: { ...state.join, machine: message.machine, copied: false } }, run: [] }
      case 'JoinShown':
        return {
          state: {
            ...state,
            join: { command: message.command, expiresAt: message.expiresAt, copied: false, machine: state.join?.machine ?? null },
            now: message.now,
            renewing: false,
            error: null,
          },
          // One clock per shown command: a renewal replaces the command while the clock that asked for it keeps running.
          run: state.join === null ? [{ _tag: 'Tick' }] : [],
        }
      case 'JoinClosed':
        return { state: { ...state, join: null, renewing: false }, run: [] }
      case 'JoinCopyAsked':
        return { state, run: state.join === null ? [] : [{ _tag: 'Copy', text: joinCommand(state.join) }] }
      case 'JoinCopied':
        return { state: state.join === null ? state : { ...state, join: { ...state.join, copied: message.copied } }, run: [] }
      case 'Ticked': {
        if (state.join === null) return { state: { ...state, now: message.now }, run: [] }
        const expired = message.now >= state.join.expiresAt
        return {
          state: { ...state, now: message.now, renewing: state.renewing || expired },
          run: [...(expired && !state.renewing ? [{ _tag: 'Enroll' }] : []), { _tag: 'Tick' }],
        }
      }
    }
  }

  return { State, askHosts, setHost, forgetHost, enroll, askTitles, askCandidates, copy, started, transition, messageFields }
}

/** The command for the machine being set up: the enrollment's, naming that machine so it joins under its own name. */
const joinCommand = join => (join.machine === null ? join.command : `${join.command} --id ${join.machine}`)

/** The loopback host a join command names, or null: another machine dialling it reaches itself, never this coordinator. */
const loopbackHost = command => {
  const host = /ws:\/\/(\[[^\]]+\]|[^:/\s]+)/u.exec(command)?.[1] ?? ''
  return host === 'localhost' || host === '[::1]' || host.startsWith('127.') ? host : null
}

const ago = millis => {
  const seconds = Math.max(0, Math.round((Date.now() - millis) / 1000))
  if (seconds < 60) return 'now'
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`
  return `${Math.floor(seconds / 86_400)}d ago`
}
const left = until => {
  const minutes = Math.max(1, Math.round((until - Date.now()) / 60_000))
  return minutes < 60 ? `${minutes}m left` : minutes < 1_440 ? `${Math.round(minutes / 60)}h left` : `${Math.round(minutes / 1_440)}d left`
}
/** What is left of a join command, as a clock reads it: `9:58`, `0:07`. */
const countdown = (until, now) => {
  const seconds = Math.max(0, Math.ceil((until - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
const gb = bytes => `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`
const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`

/** The words a row's status dot and badge say. */
const statusOf = host => {
  // A pause is a person's decision, so it shows even on a host that is not connected right now.
  if (host.paused) return { tone: 'warning', label: host.pausedUntil === null ? 'Paused until resumed' : `Paused · ${left(host.pausedUntil)}` }
  if (host.status === 'draining') return { tone: 'warning', label: 'Draining' }
  if (host.status === 'offline') return { tone: 'muted', label: host.lastSeenAt === 0 ? 'Never connected' : `Offline · seen ${ago(host.lastSeenAt)}` }
  if (host.status === 'busy') return { tone: 'accent', label: `Busy · ${host.outstanding}/${host.slots}` }
  return { tone: 'success', label: 'Online' }
}
const toneColor = {
  success: 'var(--notre-color-success, #2f9e44)',
  accent: 'var(--notre-color-accent)',
  warning: 'var(--notre-color-warning, #d9480f)',
  muted: 'var(--notre-color-fg-subtle)',
}

/** What the host is and has, in one line: platform, cores, slots, free disk and memory it last reported. */
const resourcesOf = host =>
  [
    host.platform === 'unknown' ? '' : `${host.platform}${host.arch === 'unknown' ? '' : ` ${host.arch}`}`,
    host.cpus > 0 ? plural(host.cpus, 'cpu') : '',
    host.slots > 0 ? plural(host.slots, 'slot') : '',
    host.freeDiskBytes === null ? '' : `${gb(host.freeDiskBytes)} disk free`,
    host.freeMemoryBytes === null ? '' : `${gb(host.freeMemoryBytes)} memory free`,
  ]
    .filter(Boolean)
    .join(' · ')

const rootStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '16px',
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '960px',
  minWidth: '0',
  margin: '0 auto',
  padding: '24px',
  color: 'var(--notre-color-fg)',
  font: 'inherit',
}
const headerStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }
const titleRowStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: '0' }
const titleStyle = { margin: '0', fontSize: '20px', fontWeight: '600', lineHeight: '1.3' }
const countStyle = {
  padding: '2px 6px',
  borderRadius: 'var(--notre-radius-sm, 3px)',
  border: '1px solid var(--notre-color-border)',
  color: 'var(--notre-color-fg-muted)',
  fontSize: '12px',
}
// An inline style has no media rule: this is 44 px under a 600 px wide viewport (a phone's finger) and the desktop's
// 32 (or 28) above it, so one style keeps DSH's density on a desk and the 44 px target on a phone.
const touchHeight = desktop => `clamp(${desktop}px, calc(44px - (100vw - 599px) * 1000), 44px)`
const buttonStyle = primary => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: touchHeight(32),
  padding: '0 12px',
  border: primary ? '1px solid transparent' : '1px solid var(--notre-color-border-strong)',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: primary ? 'var(--notre-color-fg)' : 'var(--notre-color-bg-raised)',
  color: primary ? 'var(--notre-color-bg)' : 'var(--notre-color-fg)',
  font: 'inherit',
  fontSize: '13px',
  fontWeight: '500',
  cursor: 'pointer',
})
const dangerButtonStyle = {
  ...buttonStyle(false),
  border: '1px solid transparent',
  background: 'var(--notre-color-danger, #c92a2a)',
  color: 'var(--notre-color-bg)',
}
const forgetStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  padding: '8px 10px',
  border: '1px solid var(--notre-color-border)',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-bg)',
  minWidth: '0',
}
const idStyle = { color: 'var(--notre-color-fg-subtle)', fontFamily: 'var(--notre-font-mono, ui-monospace, monospace)', fontSize: '12px' }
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
const itemStyle = first => ({ borderTop: first ? '0' : '1px solid var(--notre-color-border)', minWidth: '0' })
const rowStyle = {
  display: 'grid',
  gridTemplateColumns: '10px minmax(0, 1fr) auto',
  alignItems: 'start',
  columnGap: '10px',
  rowGap: '2px',
  boxSizing: 'border-box',
  width: '100%',
  minHeight: '44px',
  padding: '10px 16px',
  border: '0',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}
const dotStyle = tone => ({ width: '8px', height: '8px', marginTop: '6px', borderRadius: '50%', background: toneColor[tone] })
const mainStyle = { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' }
const nameRowStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', minWidth: '0' }
const nameStyle = { fontWeight: '600', overflowWrap: 'anywhere' }
const badgeStyle = tone => ({
  padding: '0 6px',
  borderRadius: 'var(--notre-radius-sm, 3px)',
  border: '1px solid var(--notre-color-border)',
  color: tone === 'warning' ? toneColor.warning : 'var(--notre-color-fg-muted)',
  fontSize: '12px',
  lineHeight: '18px',
  whiteSpace: 'nowrap',
})
const metaStyle = { color: 'var(--notre-color-fg-muted)', fontSize: '12px', overflowWrap: 'anywhere' }
const noteStyle = { color: 'var(--notre-color-fg)', fontSize: '12px', overflowWrap: 'anywhere' }
const seenStyle = { color: 'var(--notre-color-fg-subtle)', fontSize: '12px', whiteSpace: 'nowrap', marginTop: '2px' }
const controlsStyle = { display: 'flex', flexDirection: 'column', gap: '12px', padding: '4px 16px 16px 36px', minWidth: '0' }
const fieldStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: '0' }
const labelStyle = { minWidth: '72px', color: 'var(--notre-color-fg-muted)', fontSize: '12px', fontWeight: '500' }
const segmentedStyle = {
  display: 'inline-flex',
  gap: '2px',
  padding: '2px',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-bg-muted)',
}
const segmentStyle = selected => ({
  minHeight: touchHeight(28),
  minWidth: '44px',
  padding: '0 10px',
  border: '0',
  borderRadius: 'var(--notre-radius-sm, 3px)',
  background: selected ? 'var(--notre-color-bg-raised)' : 'transparent',
  boxShadow: selected ? '0 0 0 1px var(--notre-color-border)' : 'none',
  color: selected ? 'var(--notre-color-fg)' : 'var(--notre-color-fg-muted)',
  font: 'inherit',
  fontSize: '12px',
  fontWeight: '500',
  cursor: 'pointer',
})
const noteInputStyle = {
  flex: '1 1 240px',
  boxSizing: 'border-box',
  minWidth: '0',
  height: touchHeight(32),
  padding: '6px 8px',
  border: '1px solid var(--notre-color-border-strong)',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-bg)',
  color: 'var(--notre-color-fg)',
  font: 'inherit',
  fontSize: '13px',
}
const joinStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '12px 16px',
  border: '1px solid var(--notre-color-border)',
  borderRadius: 'var(--notre-radius-lg, 6px)',
  background: 'var(--notre-color-bg-raised)',
}
const codeBoxStyle = { position: 'relative', minWidth: '0' }
const codeStyle = {
  margin: '0',
  padding: '8px 40px 8px 10px',
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-bg-muted)',
  fontFamily: 'var(--notre-font-mono, ui-monospace, monospace)',
  fontSize: '12px',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
  userSelect: 'all',
}
// Lucide's copy and check, drawn in the text colour: GitHub's and Tailscale's icon in the command's corner.
const copyIcon =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect width='14' height='14' x='8' y='8' rx='2'/%3E%3Cpath d='M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'/%3E%3C/svg%3E\")"
const checkIcon =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E\")"
const copyButtonStyle = {
  position: 'absolute',
  top: '4px',
  right: '4px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: touchHeight(28),
  height: touchHeight(28),
  padding: '0',
  border: '0',
  borderRadius: 'var(--notre-radius-sm, 3px)',
  background: 'transparent',
  color: 'var(--notre-color-fg-muted)',
  cursor: 'pointer',
}
const glyphStyle = icon => ({
  width: '14px',
  height: '14px',
  background: 'currentColor',
  maskImage: icon,
  maskRepeat: 'no-repeat',
  maskSize: 'contain',
  WebkitMaskImage: icon,
})
const candidatesStyle = { display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '4px', minWidth: '0' }
const candidateRowStyle = first => ({
  display: 'grid',
  gridTemplateColumns: '10px minmax(0, 1fr) auto',
  alignItems: 'center',
  columnGap: '10px',
  minHeight: '44px',
  padding: '6px 12px',
  borderTop: first ? '0' : '1px solid var(--notre-color-border)',
})
const noticeStyle = {
  margin: '0',
  padding: '32px 24px',
  border: '1px dashed var(--notre-color-border-strong)',
  borderRadius: 'var(--notre-radius-lg, 6px)',
  color: 'var(--notre-color-fg-muted)',
  textAlign: 'center',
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
  const fleet = hostsOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(fleet.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({ OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) } })

  const seenOrFailed = answer => ('hosts' in answer ? Message.Seen({ hosts: answer.hosts }) : Message.Failed({ message: answer.failed }))
  class Load extends api.ui.Command.Service()('fleet/Load', { args: {}, success: Message }) {}
  class Poll extends api.ui.Command.Service()('fleet/Poll', { args: {}, success: Message }) {}
  class SetHost extends api.ui.Command.Service()('fleet/SetHost', { args: { input: Schema.Record(Schema.String, Schema.Json) }, success: Message }) {}
  class ForgetHost extends api.ui.Command.Service()('fleet/ForgetHost', {
    args: { host: Schema.String, confirm: Schema.Boolean },
    success: Message,
  }) {}
  class Enroll extends api.ui.Command.Service()('fleet/Enroll', { args: {}, success: Message }) {}
  class Titles extends api.ui.Command.Service()('fleet/Titles', { args: { ids: Schema.Array(Schema.String) }, success: Message }) {}
  class Tick extends api.ui.Command.Service()('fleet/Tick', { args: {}, success: Message }) {}
  class Copy extends api.ui.Command.Service()('fleet/Copy', { args: { text: Schema.String }, success: Message }) {}
  class FindCandidates extends api.ui.Command.Service()('fleet/Candidates', { args: {}, success: Message }) {}
  const services = [
    Load.toLayer(Effect.succeed(() => Effect.map(fleet.askHosts(), seenOrFailed))),
    Poll.toLayer(Effect.succeed(() => Effect.andThen(Effect.sleep(pollMillis), Effect.map(fleet.askHosts(), seenOrFailed)))),
    SetHost.toLayer(
      Effect.succeed(({ input }) =>
        Effect.map(fleet.setHost(input), answer => ('changed' in answer ? Message.Changed() : Message.Failed({ message: answer.failed }))),
      ),
    ),
    ForgetHost.toLayer(
      Effect.succeed(({ host, confirm }) =>
        Effect.map(fleet.forgetHost(confirm ? { host, confirm: true } : { host }), answer => {
          if ('changed' in answer) return Message.Changed()
          if ('preview' in answer) return Message.ForgetPreviewed({ host, summary: answer.preview })
          return Message.Failed({ message: answer.failed })
        }),
      ),
    ),
    Enroll.toLayer(
      Effect.succeed(() =>
        Effect.map(fleet.enroll(), answer =>
          'command' in answer
            ? Message.JoinShown({ command: answer.command, expiresAt: answer.expiresAt, now: answer.now })
            : Message.Failed({ message: answer.failed }),
        ),
      ),
    ),
    Titles.toLayer(Effect.succeed(({ ids }) => Effect.map(fleet.askTitles(ids), titles => Message.Titled({ titles })))),
    Copy.toLayer(Effect.succeed(({ text }) => Effect.map(fleet.copy(text), copied => Message.JoinCopied({ copied })))),
    FindCandidates.toLayer(Effect.succeed(() => Effect.map(fleet.askCandidates(), candidates => Message.CandidatesSeen({ candidates })))),
    Tick.toLayer(
      Effect.succeed(() =>
        Effect.andThen(
          Effect.sleep(tickMillis),
          Effect.sync(() => Message.Ticked({ now: Date.now() })),
        ),
      ),
    ),
  ]
  const commandOf = run => {
    if (run._tag === 'Poll') return Poll.make()
    if (run._tag === 'Set') return SetHost.make({ input: run.input })
    if (run._tag === 'Forget') return ForgetHost.make({ host: run.input.host, confirm: run.input.confirm === true })
    if (run._tag === 'Enroll') return Enroll.make()
    if (run._tag === 'Titles') return Titles.make({ ids: run.ids })
    if (run._tag === 'Tick') return Tick.make()
    if (run._tag === 'Copy') return Copy.make({ text: run.text })
    if (run._tag === 'Candidates') return FindCandidates.make()
    return Load.make()
  }
  const step = ($, message) => {
    const next = fleet.transition($.model, message)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const controls = (h, host, state) =>
    h.div
      .attr('data-fleet-controls', host.id)
      .attr('id', `fleet-controls-${host.id}`)
      .style(controlsStyle)
      .children(
        h.div.style(fieldStyle).children(
          h.span.style(labelStyle).children('Name'),
          h.input
            .attr('type', 'text')
            .attr('aria-label', `Name of ${host.id}`)
            .attr('data-fleet-name-input', host.id)
            .attr('placeholder', host.id)
            .attr('maxlength', '80')
            .value(state.nameDraft)
            .on('input', ({ value }) => Message.NameDrafted({ text: value }))
            .style(noteInputStyle),
          h.button
            .attr('type', 'button')
            .attr('data-fleet-name-save', host.id)
            .disabled(state.nameDraft.trim() === host.name)
            .on('click', Message.NameSaved({ host: host.id }))
            .style(buttonStyle(false))
            .children('Rename'),
        ),
        h.div.style(fieldStyle).children(
          h.span.style(labelStyle).children('Auto weight'),
          h.div
            .attr('role', 'radiogroup')
            .attr('aria-label', `Auto weight of ${host.id}`)
            .style(segmentedStyle)
            .children(
              ...[1, 2, 4].map(weight =>
                h.button
                  .attr('type', 'button')
                  .attr('role', 'radio')
                  .attr('aria-checked', host.weight === weight ? 'true' : 'false')
                  .attr('data-fleet-weight', String(weight))
                  .on('click', Message.Weighted({ host: host.id, weight }))
                  .style(segmentStyle(host.weight === weight))
                  .children(`×${weight}`),
              ),
            ),
        ),
        h.div.style(fieldStyle).children(
          h.span.style(labelStyle).children('Pause'),
          ...(host.paused
            ? [
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-resume', host.id)
                  .on('click', Message.Resumed({ host: host.id }))
                  .style(buttonStyle(false))
                  .children('Resume'),
              ]
            : pauses.map(pause =>
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-pause', String(pause.minutes))
                  .on('click', Message.Paused({ host: host.id, minutes: pause.minutes }))
                  .style(buttonStyle(false))
                  .children(pause.label),
              )),
        ),
        h.div.style(fieldStyle).children(
          h.span.style(labelStyle).children('Note'),
          h.input
            .attr('type', 'text')
            .attr('aria-label', `Note for ${host.id}`)
            .attr('data-fleet-note-input', host.id)
            .attr('placeholder', 'Windows; at most one suite; never lands')
            .attr('maxlength', '500')
            .value(state.draft)
            .on('input', ({ value }) => Message.Drafted({ text: value }))
            .style(noteInputStyle),
          h.button
            .attr('type', 'button')
            .attr('data-fleet-note-save', host.id)
            .disabled(state.draft.trim() === host.note)
            .on('click', Message.NoteSaved({ host: host.id }))
            .style(buttonStyle(false))
            .children('Save'),
        ),
        state.forget?.host === host.id
          ? h.div
              .attr('role', 'alert')
              .attr('data-fleet-forget-preview', host.id)
              .style(forgetStyle)
              .children(
                h.span.style({ ...noteStyle, flex: '1 1 240px' }).children(`${state.forget.summary.charAt(0).toUpperCase()}${state.forget.summary.slice(1)}.`),
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-forget-confirm', host.id)
                  .on('click', Message.ForgetConfirmed({ host: host.id }))
                  .style(dangerButtonStyle)
                  .children('Forget'),
                h.button.attr('type', 'button').on('click', Message.ForgetCancelled()).style(buttonStyle(false)).children('Cancel'),
              )
          : h.div.style(fieldStyle).children(
              h.span.style(labelStyle).children('Remove'),
              h.button
                .attr('type', 'button')
                .attr('data-fleet-forget', host.id)
                .on('click', Message.ForgetAsked({ host: host.id }))
                .style(buttonStyle(false))
                .children('Forget host…'),
            ),
      )

  const hostRow = (h, host, index, state) => {
    const status = statusOf(host)
    const open = state.open === host.id
    const resources = resourcesOf(host)
    const working = host.threads.map(id => state.titles[id] || id.slice(0, 8))
    return h.li
      .key(host.id)
      .attr('data-fleet-host', host.id)
      .attr('data-status', host.status)
      .style(itemStyle(index === 0))
      .children(
        h.button
          .attr('type', 'button')
          .attr('aria-expanded', open ? 'true' : 'false')
          .attr('aria-controls', `fleet-controls-${host.id}`)
          .on('click', Message.Toggled({ host: host.id }))
          .style(rowStyle)
          .children(
            h.span.attr('aria-hidden', 'true').style(dotStyle(status.tone)),
            h.span.style(mainStyle).children(
              h.span.style(nameRowStyle).children(
                h.span
                  .attr('data-fleet-name', '')
                  .style(nameStyle)
                  .children(host.name === '' ? host.id : host.name),
                ...(host.name === '' ? [] : [h.span.attr('data-fleet-id', '').style(idStyle).children(host.id)]),
                h.span.attr('data-fleet-status', '').style(badgeStyle(status.tone)).children(status.label),
                ...(host.weight === 1 ? [] : [h.span.attr('data-fleet-weight-badge', '').style(badgeStyle('muted')).children(`×${host.weight}`)]),
              ),
              ...(resources === '' ? [] : [h.span.style(metaStyle).children(resources)]),
              ...(working.length === 0
                ? []
                : [
                    h.span
                      .attr('data-fleet-threads', '')
                      .style(metaStyle)
                      .children(`Working on ${working.join(', ')}`),
                  ]),
              ...(host.note === '' ? [] : [h.span.attr('data-fleet-note', '').style(noteStyle).children(host.note)]),
            ),
            h.span.style(seenStyle).children(host.connected ? 'now' : host.lastSeenAt === 0 ? '' : ago(host.lastSeenAt)),
          ),
        ...(open ? [controls(h, host, state)] : []),
      )
  }

  /**
   * Tailscale's Machines list inside Add a machine: the online computers a plugin found that the fleet does not know, each
   * with Set up, which names it in the command above. Nothing runs on the other machine from here: the person pastes it.
   */
  const candidateList = (h, state) => {
    const found = state.candidates
    if (found === null || (found.candidates.length === 0 && found.notes.length === 0)) return []
    return [
      h.div
        .attr('data-fleet-candidates', String(found.candidates.length))
        .style(candidatesStyle)
        .children(
          h.span.style(labelStyle).children('On your tailnet'),
          ...(found.candidates.length === 0
            ? []
            : [
                h.ul
                  .attr('aria-label', 'Machines that can join')
                  .style(listStyle)
                  .children(
                    ...found.candidates.map((candidate, index) => {
                      const chosen = state.join?.machine === candidate.name
                      return h.li
                        .key(candidate.name)
                        .attr('data-fleet-candidate', candidate.name)
                        .style(candidateRowStyle(index === 0))
                        .children(
                          h.span.attr('aria-hidden', 'true').style(dotStyle('success')),
                          h.span
                            .style(mainStyle)
                            .children(
                              h.span.style(nameStyle).children(candidate.name),
                              h.span.style(metaStyle).children([candidate.os, candidate.address].filter(Boolean).join(' · ')),
                            ),
                          h.button
                            .attr('type', 'button')
                            .attr('data-fleet-setup', candidate.name)
                            .attr('aria-pressed', chosen ? 'true' : 'false')
                            .on('click', Message.SetUpAsked({ machine: chosen ? null : candidate.name }))
                            .style(buttonStyle(false))
                            .children(chosen ? 'Selected' : 'Set up'),
                        )
                    }),
                  ),
              ]),
          ...found.notes.map(note => h.span.attr('data-fleet-candidates-note', note.source).style(metaStyle).children(note.message)),
        ),
    ]
  }

  const Panel = api.html.Html.component({ name: 'FleetPanel', model: fleet.State, message: Message, events: Events }).make({
    init: $ => $.set(fleet.started()).run(Load.make()),
    update: {
      Seen: step,
      Titled: step,
      Failed: step,
      Toggled: step,
      Drafted: step,
      NameDrafted: step,
      NameSaved: step,
      ForgetAsked: step,
      ForgetPreviewed: step,
      ForgetConfirmed: step,
      ForgetCancelled: step,
      Weighted: step,
      Paused: step,
      Resumed: step,
      NoteSaved: step,
      Changed: step,
      JoinAsked: step,
      JoinShown: step,
      JoinClosed: step,
      Ticked: step,
      JoinCopyAsked: step,
      JoinCopied: step,
      CandidatesSeen: step,
      SetUpAsked: step,
    },
    view: (h, state) => {
      const hosts = state.hosts ?? []
      const connected = hosts.filter(host => host.connected).length
      const paused = hosts.filter(host => host.paused).length
      const counts = [plural(hosts.length, 'host'), `${connected} connected`, ...(paused === 0 ? [] : [`${paused} paused`])].join(' · ')
      const children = [
        h.header
          .attr('data-panel-header', '')
          .style(headerStyle)
          .children(
            h.div
              .style(titleRowStyle)
              .children(
                h.h1.style(titleStyle).children('Fleet'),
                ...(state.hosts === null ? [] : [h.span.attr('data-fleet-count', '').style(countStyle).children(counts)]),
              ),
            h.button.attr('type', 'button').attr('data-fleet-add', '').on('click', Message.JoinAsked()).style(buttonStyle(true)).children('Add a machine'),
          ),
      ]
      if (state.join !== null)
        children.push(
          h.section
            .attr('aria-label', 'Add a machine')
            .attr('data-fleet-join', '')
            .style(joinStyle)
            .children(
              h.span
                .attr('data-fleet-join-target', state.join.machine ?? '')
                .style(metaStyle)
                .children(state.join.machine === null ? 'On the other machine, run:' : `On ${state.join.machine}, run:`),
              h.div.style(codeBoxStyle).children(
                h.pre.style(codeStyle).children(joinCommand(state.join)),
                h.button
                  .attr('type', 'button')
                  .attr('data-fleet-join-copy', '')
                  .attr('aria-label', state.join.copied ? 'Copied' : 'Copy the command')
                  .attr('data-tip', state.join.copied ? 'Copied' : 'Copy')
                  .on('click', Message.JoinCopyAsked())
                  .style(copyButtonStyle)
                  .children(h.span.attr('aria-hidden', 'true').style(glyphStyle(state.join.copied ? checkIcon : copyIcon))),
              ),
              ...(loopbackHost(state.join.command) === null
                ? []
                : [
                    h.p
                      .attr('role', 'note')
                      .attr('data-fleet-join-loopback', '')
                      .style(errorStyle)
                      .children(
                        `Only this machine can reach ${loopbackHost(state.join.command)}: run notre config set fleet.listen '{"host":"<this machine's tailnet address>","port":0}' here, then add the machine again.`,
                      ),
                  ]),
              h.div.style(fieldStyle).children(
                h.span
                  .attr('data-fleet-join-expiry', '')
                  .attr('role', 'timer')
                  .style(metaStyle)
                  .children(
                    state.renewing
                      ? 'Expired · issuing a new command…'
                      : `Expires in ${countdown(state.join.expiresAt, state.now)}${state.join.machine === null ? ' · joins under its hostname; --id <name> picks another' : ''}`,
                  ),
                h.button.attr('type', 'button').on('click', Message.JoinClosed()).style(buttonStyle(false)).children('Done'),
              ),
              ...candidateList(h, state),
            ),
        )
      if (state.error !== null) children.push(h.p.attr('role', 'status').attr('data-fleet-state', 'error').style(errorStyle).children(state.error))
      if (state.hosts === null) children.push(h.p.attr('role', 'status').style(noticeStyle).children('Loading hosts…'))
      else if (hosts.length === 0)
        children.push(
          h.p
            .attr('role', 'status')
            .attr('data-fleet-state', 'empty')
            .style(noticeStyle)
            .children('No machine has joined yet. Add a machine to run tests and turns on it.'),
        )
      else
        children.push(
          h.ul
            .attr('aria-label', 'Hosts')
            .style(listStyle)
            .children(...hosts.map((host, index) => hostRow(h, host, index, state))),
        )
      return h.div
        .attr('data-fleet-panel', '')
        .style(rootStyle)
        .children(...children)
    },
  })

  return { component: Panel.pipe(api.ui.Component.provide(services)), events: Events }
}
