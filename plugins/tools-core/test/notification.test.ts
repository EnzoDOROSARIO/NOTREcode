import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeInboxPlugin } from '@maocode/inbox'
import { inboxList } from '@maocode/inbox/contracts'
import { type Invocation, Kernel, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { notificationRoutingPlugin } from '@maocode/notification-routing'
import {
  notificationsMute,
  notificationsSetQuietHours,
  notificationsUnmute,
  notifyRoute,
  type RouteOutcome,
  type RouteRequest,
} from '@maocode/notification-routing/contracts'
import { runsPlugin } from '@maocode/runs'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { Effect, FileSystem, Path } from 'effect'
import { publishShellOsc, shellNotificationKinds, shellOscDedupeKey, shellOscKind } from '../src/notification.ts'

/** The human behind the agent that ran the command: the only one a shell escape reaches. */
const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

const notice = {
  command: 'make test',
  thread: null,
  recipient: alice.participant.id,
  index: 0,
  title: '',
  body: 'Build finished',
}

/** A fresh SQLite file per test: rows and preferences are stored, and no test may see another's. */
const temporary = <A, E>(body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'shell-notification.db')
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([
        threadsPlugin,
        runsPlugin(),
        makeInboxPlugin({ notificationKinds: [...shellNotificationKinds] }),
        notificationRoutingPlugin({ channels: ['in-app', 'desktop'] }),
      ])
      return yield* body(kernel)
    }).pipe(Effect.provide(node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const rowsFor = (kernel: KernelShape, who: Invocation) => kernel.invoke(inboxList, { status: 'all' }).pipe(withInvocation(who))

const route = (severity: 'failed' | 'info'): RouteRequest => ({
  audience: { _tag: 'Participant', participant: alice.participant.id },
  kind: shellOscKind.id,
  severity,
  subject: { kind: 'shell', id: notice.command },
  channels: ['in-app', 'desktop'],
})

const channels = (outcome: RouteOutcome) => {
  assert.strictEqual(outcome._tag, 'Routed')
  if (outcome._tag !== 'Routed') throw new Error('the router refused')
  return outcome.recipients[0]?.channels
}

describe('shell.osc notification', () => {
  it.effect('a command’s escape reaches the person behind the call as one row, and its own escape twice stays one row', () =>
    temporary(kernel =>
      Effect.gen(function* () {
        yield* publishShellOsc(notice).pipe(Effect.provideService(Kernel, kernel))
        const rows = (yield* rowsFor(kernel, alice)).items
        assert.lengthOf(rows, 1)
        const [row] = rows
        if (row === undefined) return yield* Effect.die('no row')
        // A command that sent no title keeps the row readable, as the legacy `shell <command>` source did.
        assert.strictEqual(row.title, `shell ${notice.command}`)
        assert.strictEqual(row.body, 'Build finished')
        const recorded = row.notification
        if (recorded === null) return yield* Effect.die('a center row carries its notice')
        assert.strictEqual(recorded.kind, shellOscKind.id)
        assert.strictEqual(recorded.severity, 'info')
        assert.strictEqual(recorded.eventId, shellOscDedupeKey({ command: notice.command, index: notice.index }))
        assert.deepStrictEqual(recorded.subject, { kind: 'shell', id: notice.command })
        // Draining the same stream again is the same escape, not a second row.
        yield* publishShellOsc(notice).pipe(Effect.provideService(Kernel, kernel))
        assert.lengthOf((yield* rowsFor(kernel, alice)).items, 1)
      }),
    ),
  )

  it.effect('the recipient’s routing still applies: a mute and quiet hours silence the interruption, never the record', () =>
    temporary(kernel =>
      Effect.gen(function* () {
        yield* publishShellOsc(notice).pipe(Effect.provideService(Kernel, kernel))
        yield* kernel.invoke(notificationsMute, { kind: shellOscKind.id }).pipe(withInvocation(alice))
        assert.deepStrictEqual(channels(yield* kernel.invoke(notifyRoute, route('info')).pipe(withInvocation(alice))), [
          // The in-app record is not an interruption, so a mute never silences it.
          { channel: 'in-app', decision: 'deliver', reason: 'default' },
          { channel: 'desktop', decision: 'suppress', reason: 'mute' },
        ])
        yield* kernel.invoke(notificationsUnmute, { kind: shellOscKind.id }).pipe(withInvocation(alice))
        yield* kernel
          .invoke(notificationsSetQuietHours, {
            quiet: { zone: 'Europe/Paris', days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'], start: '00:00', end: '23:59' },
          })
          .pipe(withInvocation(alice))
        assert.deepStrictEqual(channels(yield* kernel.invoke(notifyRoute, route('info')).pipe(withInvocation(alice))), [
          { channel: 'in-app', decision: 'deliver', reason: 'default' },
          { channel: 'desktop', decision: 'suppress', reason: 'quiet-hours' },
        ])
        assert.lengthOf((yield* rowsFor(kernel, alice)).items, 1, 'routing decides channels, never the record')
      }),
    ),
  )
})
