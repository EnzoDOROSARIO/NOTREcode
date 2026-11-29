// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import { pushSettingsSection } from '../src/web-push/plugin.ts'

/**
 * Settings › Notifications on the plugin UI API v2: the producer asks for `version: 2`, and the page mounts the module
 * as an Effect UI island. Its reads and writes go to a scene; the browser's push surface (`Notification`, the service
 * worker's `pushManager`) is the device's own, so this file stands one in for the switch to reach `push.subscribe`.
 */

const services = Layer.provideMerge(temporaryDatabase('push-ui-v2.db'), NodeServices.layer)

const push = { slot: pushSettingsSection.slot, id: pushSettingsSection.id, module: pushSettingsSection.source.path }

/** A device that already allowed notifications and whose service worker hands out one subscription. */
const grantedDevice = Effect.acquireRelease(
  Effect.sync(() => {
    const subscription = { endpoint: 'https://push.example/device-1', toJSON: () => ({ keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }) }
    const registration = { pushManager: { subscribe: () => Promise.resolve(subscription), getSubscription: () => Promise.resolve(null) } }
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: { permission: 'granted', requestPermission: () => Promise.resolve('granted') },
    })
    Object.defineProperty(globalThis, 'PushManager', { configurable: true, value: class PushManager {} })
    Object.defineProperty(globalThis.navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve(registration) } })
  }),
  () =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis, 'Notification')
      Reflect.deleteProperty(globalThis, 'PushManager')
      Reflect.deleteProperty(globalThis.navigator, 'serviceWorker')
    }),
)

describe('Settings › Notifications on Effect UI', () => {
  it('asks the page for the Effect UI body', () => {
    assert.deepStrictEqual(pushSettingsSection.source, { _tag: 'Module', path: 'ui/push.js', version: 2 })
  })

  it.effect('reads this device as off, and the switch stores its subscription through push.subscribe', () =>
    Effect.gen(function* () {
      yield* grantedDevice
      const calls: Array<string> = []
      const origin = globalThis.location.origin
      const { mount } = yield* pluginSlots({
        plugin: 'web-push',
        folder: 'plugins/inbox',
        modules: [push],
        fixtures: [{ operation: 'push.publicKey', reply: { ok: true, output: { publicKey: 'AQID' } } }],
        call: operation => {
          calls.push(operation)
          if (operation === 'push.subscribe') return { ok: true, output: {} }
          if (operation !== 'push.list') return undefined
          const subscribed = calls.includes('push.subscribe')
          return { ok: true, output: { subscriptions: subscribed ? [{ id: 'sub-1', origin }] : [] } }
        },
      })
      const shown = yield* mount(push, {})
      yield* appeared(shown, '[data-push-settings="off"] #push-status', 'Notifications are allowed; turn push on for this device.')
      const toggle = yield* appeared(shown, '#push-toggle[role="switch"]:not([disabled])')
      if (toggle instanceof HTMLElement) toggle.click()
      yield* appeared(shown, '#push-notice', 'Push notifications are on for this device.')
      yield* appeared(shown, '[data-push-settings="on"] #push-status', 'Subscribed: notifications reach this device.')
      assert.deepStrictEqual(calls, ['push.list', 'push.subscribe', 'push.list'])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
