import { definePlugin } from '@notrecode/kernel/plugin'
import { NotificationInstallation, NotificationRoutes } from '@notrecode/runtime-contracts/notifications'
import { Effect, Option } from 'effect'
import { NotificationRoutingConfig } from './settings.ts'

/**
 * The `notification-routing` built-in entry, as data (the runtime builds the registry entry from it,
 * `distribution-entries.ts`). The kinds it lists and the channels it decides come from the host that composed the
 * producers (`NotificationInstallation`); a host that provides none routes the in-app record only and lists no kind.
 */
export const notificationRoutingBuiltin = {
  id: 'notification-routing',
  description: 'Notification routing and per-person preferences: who one event reaches, and which channel may interrupt them now.',
  enabledByDefault: true,
  config: NotificationRoutingConfig,
  manifest: {
    tags: ['collaboration'] as const,
    area: 'general' as const,
    requires: { plugins: ['threads'] },
    capabilities: {
      operations: [
        'notify.route',
        'notifications.preferences',
        'notifications.setPreference',
        'notifications.setQuietHours',
        'notifications.mute',
        'notifications.unmute',
      ],
    },
  },
  load: async (config: NotificationRoutingConfig) => {
    const { notificationRoutingPlugin } = await import('./plugin.ts')
    const options = { ...config, resolveAudience: NotificationRoutes.resolveAudience }
    return [
      definePlugin({
        ...notificationRoutingPlugin(options),
        setup: Effect.gen(function* () {
          const installation = yield* Effect.serviceOption(NotificationInstallation)
          if (Option.isNone(installation)) return yield* notificationRoutingPlugin(options).setup
          const kinds = yield* installation.value.kinds
          const channels = config.channels ?? (yield* installation.value.channels)
          return yield* notificationRoutingPlugin({
            ...options,
            channels,
            kinds: kinds.map(entry => ({ id: entry.kind.id, title: entry.kind.title, severity: entry.kind.severity })),
          }).setup
        }),
      }),
    ]
  },
}
