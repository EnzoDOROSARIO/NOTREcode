import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeInboxPlugin } from '@notrecode/inbox'
import { inboxList } from '@notrecode/inbox/contracts'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { notificationRoutingPlugin } from '@notrecode/notification-routing'
import { notificationsMute, notificationsSetQuietHours, notificationsUnmute } from '@notrecode/notification-routing/contracts'
import { notifyRoute, type RouteOutcome, type RouteRequest } from '@notrecode/runtime-contracts/notifications'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { agentOscDedupeKey, agentOscKind, agentRuntimeNotificationKinds, publishAgentOsc } from '../src/notification.ts'

/** The person the external agent runs for: the only one its escape reaches. */
const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

/** A fresh SQLite file per test: rows and preferences are stored, and no test may see another's. */
const temporary = <A, E>(body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'agent-notification.db')
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        runsPlugin(),
        makeInboxPlugin({ notificationKinds: [...agentRuntimeNotificationKinds] }),
        notificationRoutingPlugin({ channels: ['in-app', 'desktop'] }),
      ])
      return yield* body(kernel)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const rowsFor = (kernel: KernelShape, who: Invocation) => kernel.invoke(inboxList, { status: 'all' }).pipe(withInvocation(who))

const notice = (execution: string, thread: string) => ({
  execution,
  agent: 'claude',
  thread,
  recipient: { id: 'alice', kind: 'human' as const, installation: null },
  index: 0,
  title: 'Needs input',
  body: 'Which file should I open?',
})

const route = (severity: 'failed' | 'info'): RouteRequest => ({
  audience: { _tag: 'Participant', participant: alice.participant.id },
  kind: agentOscKind.id,
  severity,
  subject: { kind: 'agent', id: 'claude' },
  channels: ['in-app', 'desktop'],
})

const channels = (outcome: RouteOutcome) => {
  assert.strictEqual(outcome._tag, 'Routed')
  if (outcome._tag !== 'Routed') throw new Error('the router refused')
  return outcome.recipients[0]?.channels
}

describe('agent.osc notification', () => {
  it.effect('an external agent’s escape reaches the person behind the turn as one row, and its own escape twice stays one row', () =>
    temporary(kernel =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))
        yield* publishAgentOsc(notice('run-1', thread.id)).pipe(Effect.provideService(Kernel, kernel))
        const rows = (yield* rowsFor(kernel, alice)).items
        assert.lengthOf(rows, 1)
        const [row] = rows
        if (row === undefined) return yield* Effect.die('no row')
        assert.strictEqual(row.title, 'Needs input')
        assert.strictEqual(row.body, 'Which file should I open?')
        const recorded = row.notification
        if (recorded === null) return yield* Effect.die('a center row carries its notice')
        assert.strictEqual(recorded.kind, agentOscKind.id)
        assert.strictEqual(recorded.severity, 'info')
        assert.strictEqual(recorded.eventId, agentOscDedupeKey({ execution: 'run-1', index: 0 }))
        assert.deepStrictEqual(recorded.subject, { kind: 'agent', id: 'claude', thread: thread.id })
        // A re-read of the same escape is the same ask, not a second row.
        yield* publishAgentOsc(notice('run-1', thread.id)).pipe(Effect.provideService(Kernel, kernel))
        assert.lengthOf((yield* rowsFor(kernel, alice)).items, 1)
      }),
    ),
  )

  it.effect('two runs of the same agent are two occurrences, and re-reading one occurrence of a run stays one row', () =>
    temporary(kernel =>
      Effect.gen(function* () {
        const first = yield* kernel.invoke(threadsCreate, { title: 'First task' }).pipe(withInvocation(alice))
        const second = yield* kernel.invoke(threadsCreate, { title: 'Second task' }).pipe(withInvocation(alice))
        // One agent, two turns, in two threads: the CLI prints the same escape in both, and each turn is its own
        // occurrence. The agent's name is what the row shows, never what addresses it.
        yield* publishAgentOsc(notice('run-1', first.id)).pipe(Effect.provideService(Kernel, kernel))
        yield* publishAgentOsc(notice('run-2', second.id)).pipe(Effect.provideService(Kernel, kernel))
        const rows = (yield* rowsFor(kernel, alice)).items
        assert.lengthOf(rows, 2, 'a second turn of the same agent is a second notice')
        const recorded = rows.map(row => row.notification)
        assert.lengthOf(new Set(recorded.map(entry => entry?.eventId ?? '')), 2, 'the two turns are addressed by distinct keys')
        assert.deepStrictEqual(
          recorded.map(entry => entry?.subject.thread).sort(),
          [first.id, second.id].sort(),
          'each notice names the thread whose turn raised it',
        )
        // Re-reading the first turn's escape is that same notice, not a third.
        yield* publishAgentOsc(notice('run-1', first.id)).pipe(Effect.provideService(Kernel, kernel))
        assert.lengthOf((yield* rowsFor(kernel, alice)).items, 2, 're-reading an occurrence is not a new notice')
      }),
    ),
  )

  it.effect('the recipient’s routing still applies: a mute and quiet hours silence the interruption, never the record', () =>
    temporary(kernel =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))
        yield* publishAgentOsc(notice('run-1', thread.id)).pipe(Effect.provideService(Kernel, kernel))
        yield* kernel.invoke(notificationsMute, { kind: agentOscKind.id }).pipe(withInvocation(alice))
        assert.deepStrictEqual(channels(yield* kernel.invoke(notifyRoute, route('info')).pipe(withInvocation(alice))), [
          // The in-app record is not an interruption, so a mute never silences it.
          { channel: 'in-app', decision: 'deliver', reason: 'default' },
          { channel: 'desktop', decision: 'suppress', reason: 'mute' },
        ])
        yield* kernel.invoke(notificationsUnmute, { kind: agentOscKind.id }).pipe(withInvocation(alice))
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
