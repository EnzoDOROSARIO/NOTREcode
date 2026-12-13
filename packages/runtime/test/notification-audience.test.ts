import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { human } from '@notrecode/kernel-test/invocation'
import { NotificationAudienceUnsupported, notificationsAudience, type RouteRequest } from '@notrecode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { resolveNotificationAudience } from '../src/notification-audience.ts'

/**
 * Who a notification reaches is a seam, not a list of two plugins' ids (ownership-round-2 S5): any roster plugin wraps
 * `notifications.audience` for the audiences it decides, and the runtime's resolver asks the seam. A third roster plugin
 * — here one that owns Team audiences without the team plugin — is asked like members and team are.
 */

const base = definePlugin({
  id: 'runtime-base',
  version: '0.0.0',
  operations: [notificationsAudience],
  setup: Effect.succeed([
    contribute(notificationsAudience).impl({
      name: 'undecided',
      run: request => Effect.fail(new NotificationAudienceUnsupported({ audience: request.audience._tag, message: 'undecided', hint: 'turn one on' })),
    }),
  ]),
})

const guild = definePlugin({
  id: 'guild-roster',
  version: '0.0.0',
  setup: Effect.succeed([
    whenLoaded(
      contribute(notificationsAudience).around({
        name: 'guild',
        wrap: next => request =>
          request.audience._tag === 'Team' ? Effect.succeed([{ id: 'ada', kind: 'human', installation: 'did:key:guild' }]) : next(request),
      }),
    ),
  ]),
})

const request = (audience: RouteRequest['audience']): RouteRequest => ({
  audience,
  kind: 'test.event',
  severity: 'info',
  subject: { kind: 'thread', id: 't-1' },
})

describe('notification audiences', () => {
  it.effect('a third roster plugin decides its audience through the seam, and what nobody decides is refused', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([base, guild])
      const resolve = (audience: RouteRequest['audience']) =>
        resolveNotificationAudience({ request: request(audience), invocation: human('owner') }).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(yield* resolve({ _tag: 'Team', team: 'notre://did:key:guild/team/1' }), [
        { id: 'ada', kind: 'human', installation: 'did:key:guild' },
      ])
      const refused = yield* Effect.flip(resolve({ _tag: 'Owner' }))
      assert.strictEqual(refused.audience, 'Owner')
      assert.strictEqual(refused.hint, 'turn one on')
    }),
  )
})
