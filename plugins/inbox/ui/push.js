// Settings › Notifications: Web Push for this browser or installed app. The opt-in is per device (the browser mints the
// subscription), so this section is a page module: it needs `Notification` and `navigator.serviceWorker`, which a
// sandboxed frame does not have. Turning it on stores the subscription through `push.subscribe`, and the server sends
// to it from the inbox's delivery tap.
export default api => {
  const { Schema, Effect } = api

  /**
   * The permission prompt must start inside the click (iOS only shows it during a user gesture), so the click handler
   * opens it and stores the promise here; the command awaits the same promise instead of asking again.
   */
  let permissionRequest = null

  const Status = Schema.Struct({
    supported: Schema.Boolean,
    /** The browser's `Notification.permission`: `default`, `granted` or `denied`. */
    permission: Schema.String,
    subscribed: Schema.Boolean,
  })
  const State = Schema.Struct({
    ...Status.fields,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  })
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion({
    Toggled: {},
    Busy: {},
    Ready: { status: Status },
    Failed: { error: Schema.String },
    Done: { notice: Schema.String },
  })

  const unsupported = () =>
    typeof globalThis.Notification === 'undefined' || globalThis.navigator?.serviceWorker === undefined || !('PushManager' in globalThis)

  /** The VAPID key the server signs with, as the bytes `applicationServerKey` takes. */
  const keyBytes = base64url => {
    const text = base64url.replaceAll('-', '+').replaceAll('_', '/')
    const padded = text + '='.repeat((4 - (text.length % 4)) % 4)
    return Uint8Array.from(atob(padded), character => character.charCodeAt(0))
  }

  const failure = (fallback, error) => Message.Failed({ error: `${error?.message ?? fallback}.` })

  /** This device's rows on the server match by origin: the endpoint itself is never returned. */
  const ownSubscriptions = Effect.gen(function* () {
    const listed = yield* api.invoke('push.list', {})
    const origin = globalThis.location?.origin
    return (listed?.subscriptions ?? []).filter(subscription => subscription.origin === origin)
  })

  const ReadStatus = api.Command.define('PushReadStatus', {
    args: {},
    messages: [Message.Ready, Message.Failed],
    execute: () =>
      unsupported()
        ? Effect.succeed(Message.Ready({ status: { supported: false, permission: 'default', subscribed: false } }))
        : Effect.match(ownSubscriptions, {
            onSuccess: subscriptions =>
              Message.Ready({ status: { supported: true, permission: globalThis.Notification.permission, subscribed: subscriptions.length > 0 } }),
            onFailure: error => failure('Push status could not be read; reload Settings to retry', error),
          }),
  })

  const Subscribe = api.Command.define('PushSubscribe', {
    args: {},
    messages: [Message.Done, Message.Failed],
    execute: () =>
      Effect.match(
        Effect.gen(function* () {
          const permission = yield* Effect.promise(() => permissionRequest ?? Promise.resolve(globalThis.Notification.permission))
          if (permission !== 'granted')
            return yield* Effect.fail(new Error('notifications are blocked for this site: allow them in the browser site settings, then try again'))
          const registration = yield* Effect.promise(() => globalThis.navigator.serviceWorker.ready)
          const { publicKey } = yield* api.invoke('push.publicKey', {})
          const subscription = yield* Effect.promise(() =>
            registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }),
          )
          const keys = subscription.toJSON().keys
          yield* api.invoke('push.subscribe', {
            endpoint: subscription.endpoint,
            keys: { p256dh: keys.p256dh, auth: keys.auth },
            label: globalThis.navigator.userAgent.slice(0, 80),
          })
          return Message.Done({ notice: 'Push notifications are on for this device.' })
        }),
        { onSuccess: message => message, onFailure: error => failure('Push could not be turned on', error) },
      ),
  })

  const Unsubscribe = api.Command.define('PushUnsubscribe', {
    args: {},
    messages: [Message.Done, Message.Failed],
    execute: () =>
      Effect.match(
        Effect.gen(function* () {
          yield* Effect.promise(async () => {
            const registration = await globalThis.navigator.serviceWorker.ready
            const subscription = await registration.pushManager.getSubscription()
            if (subscription !== null) await subscription.unsubscribe()
          })
          // The server stores one row per device origin, so removing them all covers a subscription this page no longer has.
          const stored = yield* ownSubscriptions
          yield* Effect.forEach(stored, row => api.invoke('push.unsubscribe', { id: row.id }), { discard: true })
          return Message.Done({ notice: 'Push notifications are off for this device.' })
        }),
        { onSuccess: message => message, onFailure: error => failure('Push could not be turned off', error) },
      ),
  })

  const rowStyle = { display: 'flex', alignItems: 'center', gap: '12px', minHeight: '44px', cursor: 'pointer' }
  const switchStyle = { width: '20px', height: '20px', margin: '0', accentColor: 'var(--mao-color-accent)' }
  const noteStyle = { margin: '4px 0 0', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' }
  const statusStyle = { margin: '0 0 4px', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' }

  const statusLine = state => {
    if (!state.supported) return 'This browser cannot receive push notifications.'
    if (state.permission === 'denied') return 'Notifications are blocked for this site: allow them in the browser site settings, then reload.'
    if (state.busy) return 'Working…'
    if (state.subscribed) return 'Subscribed: notifications reach this device.'
    return state.permission === 'granted' ? 'Notifications are allowed; turn push on for this device.' : 'Notifications are not allowed yet.'
  }

  const view = api.defineView((state, _input, h) => {
    const on = state.subscribed
    return h.div(
      [h.DataAttribute('push-settings', on ? 'on' : 'off')],
      [
        h.p([h.Id('push-status'), h.Role('status'), h.Style(statusStyle)], [statusLine(state)]),
        h.label(
          [h.Style({ ...rowStyle, opacity: state.supported ? '1' : '0.6' })],
          [
            h.input([
              h.Id('push-toggle'),
              h.Type('checkbox'),
              h.Role('switch'),
              h.Checked(on),
              h.Disabled(!state.supported || state.busy || state.permission === 'denied'),
              h.AriaChecked(on),
              h.OnChange(() => {
                // The prompt starts now, inside the gesture; the command awaits this exact promise.
                if (!on && !unsupported() && globalThis.Notification.permission === 'default') permissionRequest = globalThis.Notification.requestPermission()
                return Message.Toggled()
              }),
              h.Style(switchStyle),
            ]),
            h.span([], ['Push notifications on this device']),
          ],
        ),
        state.error === null ? null : h.p([h.Id('push-error'), h.Role('alert'), h.Style(noteStyle)], [state.error]),
        state.notice === null ? null : h.p([h.Id('push-notice'), h.Style(noteStyle)], [state.notice]),
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [{ supported: true, permission: 'default', subscribed: false, busy: false, error: null, notice: null }, [ReadStatus({})]],
    update: (state, message) => {
      switch (message._tag) {
        case 'Toggled':
          return { model: { ...state, busy: true, error: null, notice: null }, commands: [state.subscribed ? Unsubscribe({}) : Subscribe({})] }
        case 'Busy':
          return { model: { ...state, busy: true } }
        case 'Ready':
          return { model: { ...state, ...message.status, busy: false } }
        case 'Failed':
          return { model: { ...state, busy: false, error: message.error }, commands: [ReadStatus({})] }
        case 'Done':
          return { model: { ...state, busy: false, error: null, notice: message.notice }, commands: [ReadStatus({})] }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
