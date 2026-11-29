// Settings › Notifications: Web Push for this browser or installed app. The opt-in is per device (the browser mints the
// subscription), so this section is a page module: it needs `Notification` and `navigator.serviceWorker`, which a
// sandboxed frame does not have. Turning it on stores the subscription through `push.subscribe`, and the server sends
// to it from the inbox's delivery tap. An Effect UI component on a page with the plugin UI API v2, the Foldkit body on
// an older page; both share the reads, the writes and one transition per message.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

const unsupported = () => typeof globalThis.Notification === 'undefined' || globalThis.navigator?.serviceWorker === undefined || !('PushManager' in globalThis)

/** The VAPID key the server signs with, as the bytes `applicationServerKey` takes. */
const keyBytes = base64url => {
  const text = base64url.replaceAll('-', '+').replaceAll('_', '/')
  const padded = text + '='.repeat((4 - (text.length % 4)) % 4)
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0))
}

const statusLine = state => {
  if (!state.supported) return 'This browser cannot receive push notifications.'
  if (state.permission === 'denied') return 'Notifications are blocked for this site: allow them in the browser site settings, then reload.'
  if (state.busy) return 'Working…'
  if (state.subscribed) return 'Subscribed: notifications reach this device.'
  return state.permission === 'granted' ? 'Notifications are allowed; turn push on for this device.' : 'Notifications are not allowed yet.'
}

const rowStyle = { display: 'flex', alignItems: 'center', gap: '12px', minHeight: '44px', cursor: 'pointer' }
const switchStyle = { width: '20px', height: '20px', margin: '0', accentColor: 'var(--mao-color-accent)' }
const noteStyle = { margin: '4px 0 0', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' }
const statusStyle = { margin: '0 0 4px', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' }

/**
 * The section's shapes, its three device calls and what each message does: `{ state, run }`, `run` naming the call to
 * make next (`read`, `subscribe` or `unsubscribe`).
 */
const pushOf = api => {
  const { Schema, Effect } = api

  /**
   * The permission prompt must start inside the click (iOS only shows it during a user gesture), so the change handler
   * opens it and stores the promise here; the subscribe call awaits the same promise instead of asking again.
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
  const messageFields = {
    Toggled: {},
    Busy: {},
    Ready: { status: Status },
    Failed: { error: Schema.String },
    Done: { notice: Schema.String },
  }

  const failed = (fallback, error) => ({ _tag: 'Failed', error: `${error?.message ?? fallback}.` })

  /** This device's rows on the server match by origin: the endpoint itself is never returned. */
  const ownSubscriptions = Effect.gen(function* () {
    const listed = yield* api.invoke('push.list', {})
    const origin = globalThis.location?.origin
    return (listed?.subscriptions ?? []).filter(subscription => subscription.origin === origin)
  })

  const read = () =>
    unsupported()
      ? Effect.succeed({ _tag: 'Ready', status: { supported: false, permission: 'default', subscribed: false } })
      : Effect.match(ownSubscriptions, {
          onSuccess: subscriptions => ({
            _tag: 'Ready',
            status: { supported: true, permission: globalThis.Notification.permission, subscribed: subscriptions.length > 0 },
          }),
          onFailure: error => failed('Push status could not be read; reload Settings to retry', error),
        })

  const subscribe = () =>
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
        return { _tag: 'Done', notice: 'Push notifications are on for this device.' }
      }),
      { onSuccess: message => message, onFailure: error => failed('Push could not be turned on', error) },
    )

  const unsubscribe = () =>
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
        return { _tag: 'Done', notice: 'Push notifications are off for this device.' }
      }),
      { onSuccess: message => message, onFailure: error => failed('Push could not be turned off', error) },
    )

  const calls = { read, subscribe, unsubscribe }

  /** A call's answer as the host's own Message. */
  const messageOf = (Message, answer) => {
    switch (answer._tag) {
      case 'Ready':
        return Message.Ready({ status: answer.status })
      case 'Done':
        return Message.Done({ notice: answer.notice })
      case 'Failed':
        return Message.Failed({ error: answer.error })
    }
  }

  /** Runs inside the change event, before the message: the prompt starts during the gesture. */
  const askPermission = state => {
    if (!state.subscribed && !unsupported() && globalThis.Notification.permission === 'default') permissionRequest = globalThis.Notification.requestPermission()
  }

  const started = () => ({ supported: true, permission: 'default', subscribed: false, busy: false, error: null, notice: null })

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Toggled':
        return { state: { ...state, busy: true, error: null, notice: null }, run: [state.subscribed ? 'unsubscribe' : 'subscribe'] }
      case 'Busy':
        return { state: { ...state, busy: true }, run: [] }
      case 'Ready':
        return { state: { ...state, ...message.status, busy: false }, run: [] }
      case 'Failed':
        return { state: { ...state, busy: false, error: message.error }, run: ['read'] }
      case 'Done':
        return { state: { ...state, busy: false, error: null, notice: message.notice }, run: ['read'] }
    }
  }

  return { State, messageFields, calls, messageOf, askPermission, started, transition }
}

const effectUi = api => {
  const { Schema, Effect } = api
  const push = pushOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(push.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Call extends api.ui.Command.Service()('web-push/Call', { args: { call: Schema.Literals(['read', 'subscribe', 'unsubscribe']) }, success: Message }) {}
  const services = [Call.toLayer(Effect.succeed(({ call }) => Effect.map(push.calls[call](), answer => push.messageOf(Message, answer))))]
  const step = ($, message) => {
    const next = push.transition($.model, message)
    return $.set(next.state).run(...next.run.map(call => Call.make({ call })))
  }

  const Section = api.html.Html.component({ name: 'PushSettings', model: push.State, message: Message, events: Events }).make({
    init: $ => $.set(push.started()).run(Call.make({ call: 'read' })),
    update: { Toggled: step, Busy: step, Ready: step, Failed: step, Done: step },
    view: (h, state) => {
      const on = state.subscribed
      return h.div.attr('data-push-settings', on ? 'on' : 'off').children(
        h.p.attr('id', 'push-status').attr('role', 'status').style(statusStyle).children(statusLine(state)),
        h.label.style({ ...rowStyle, opacity: state.supported ? '1' : '0.6' }).children(
          h.input
            .attr('id', 'push-toggle')
            .attr('type', 'checkbox')
            .attr('role', 'switch')
            .checked(on)
            .disabled(!state.supported || state.busy || state.permission === 'denied')
            .attr('aria-checked', on ? 'true' : 'false')
            .on('change', () => {
              push.askPermission(state)
              return Message.Toggled()
            })
            .style(switchStyle),
          h.span.children('Push notifications on this device'),
        ),
        ...(state.error === null ? [] : [h.p.attr('id', 'push-error').attr('role', 'alert').style(noteStyle).children(state.error)]),
        ...(state.notice === null ? [] : [h.p.attr('id', 'push-notice').style(noteStyle).children(state.notice)]),
      )
    },
  })

  return { component: Section.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const push = pushOf(api)
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion(push.messageFields)

  const commandOf = (name, call) =>
    api.Command.define(name, {
      args: {},
      messages: [Message.Ready, Message.Done, Message.Failed],
      execute: () => Effect.map(push.calls[call](), answer => push.messageOf(Message, answer)),
    })
  const commands = {
    read: commandOf('PushReadStatus', 'read'),
    subscribe: commandOf('PushSubscribe', 'subscribe'),
    unsubscribe: commandOf('PushUnsubscribe', 'unsubscribe'),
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
                push.askPermission(state)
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
    State: push.State,
    Message,
    Input,
    init: () => [push.started(), [commands.read({})]],
    update: (state, message) => {
      const next = push.transition(state, message)
      return { model: next.state, commands: next.run.map(call => commands[call]({})) }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
