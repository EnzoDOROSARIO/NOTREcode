import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeInboxPlugin } from '@notrecode/inbox'
import { inboxList } from '@notrecode/inbox/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { notificationRoutingPlugin } from '@notrecode/notification-routing'
import { notificationsMute, notificationsSetQuietHours, notificationsUnmute } from '@notrecode/notification-routing/contracts'
import { runsPlugin } from '@notrecode/runs'
import { notifyPublish, notifyRoute, PublishReceipt, type RouteOutcome, type RouteRequest } from '@notrecode/runtime-contracts/notifications'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Queue } from 'effect'
import { shellRun } from '../src/contracts.ts'
import { publishShellOsc, shellNotificationKinds, shellOscDedupeKey, shellOscKind } from '../src/notification.ts'
import { agentIn, workspace } from './harness.ts'

/** The human behind the agent that ran the command: the only one a shell escape reaches. */
const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

const notice = {
  execution: 'exec-1',
  command: 'make test',
  thread: null,
  recipient: alice.participant.id,
  index: 0,
  title: '',
  body: 'Build finished',
}

/** Two real shells: the claim is about two processes, so the deadline only bounds a hung run. */
const spawns = (count: number) => 10_000 + count * 2_000

/** A fresh SQLite file per test: rows and preferences are stored, and no test may see another's. */
const temporary = <A, E>(body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'shell-notification.db')
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        runsPlugin(),
        makeInboxPlugin({ notificationKinds: [...shellNotificationKinds] }),
        notificationRoutingPlugin({ channels: ['in-app', 'desktop'] }),
      ])
      return yield* body(kernel)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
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
        assert.strictEqual(recorded.eventId, shellOscDedupeKey({ execution: notice.execution, index: notice.index }))
        assert.deepStrictEqual(recorded.subject, { kind: 'shell', id: notice.command })
        // Draining the same stream again is the same escape, not a second row.
        yield* publishShellOsc(notice).pipe(Effect.provideService(Kernel, kernel))
        assert.lengthOf((yield* rowsFor(kernel, alice)).items, 1)
      }),
    ),
  )

  it.effect('the same command launched twice is two occurrences, and re-reading one occurrence of it stays one row', () =>
    temporary(kernel =>
      Effect.gen(function* () {
        const first = yield* kernel.invoke(threadsCreate, { title: 'first run' }).pipe(withInvocation(alice))
        const second = yield* kernel.invoke(threadsCreate, { title: 'second run' }).pipe(withInvocation(alice))
        // One command line, launched twice: the escapes it prints are the same text, and each launch is its own
        // occurrence, in its own thread. Nothing here may collapse them into one notice.
        const launch = (execution: string, thread: string) => publishShellOsc({ ...notice, execution, thread }).pipe(Effect.provideService(Kernel, kernel))
        yield* launch('exec-1', first.id)
        yield* launch('exec-2', second.id)
        const rows = (yield* rowsFor(kernel, alice)).items
        assert.lengthOf(rows, 2, 'a second launch of the same command is a second notice')
        const recorded = rows.map(row => row.notification)
        assert.lengthOf(new Set(recorded.map(entry => entry?.eventId ?? '')), 2, 'the two occurrences are addressed by distinct keys')
        assert.deepStrictEqual(
          recorded.map(entry => entry?.subject.thread).sort(),
          [first.id, second.id].sort(),
          'each notice names the thread whose execution raised it',
        )
        // Re-reading the first occurrence — the first escape of that one execution — is that same notice.
        yield* launch('exec-1', first.id)
        assert.lengthOf((yield* rowsFor(kernel, alice)).items, 2, 're-reading an occurrence is not a new notice')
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

  it.live(
    'two shells running the same command publish the same escapes as two occurrences, and the escapes leave no trace in the output',
    () =>
      Effect.gen(function* () {
        const recorded = yield* Queue.unbounded<typeof notifyPublish.input.Type>()
        // The neutral contract, implemented by a capture so the test needs no center and no database.
        const center = definePlugin({
          id: 'capture-center',
          version: '1.0.0',
          operations: [notifyPublish],
          setup: Effect.succeed([
            contribute(notifyPublish).impl({
              name: 'capture',
              run: input => Effect.as(Queue.offer(recorded, input), PublishReceipt.make({ _tag: 'Accepted' })),
            }),
          ]),
        })
        const { kernel, root } = yield* workspace({ plugins: [center] })
        const command = "printf '\\033]9;tests passed\\007'; printf '\\033]777;notify;Build;done\\033\\\\' >&2"
        const first = yield* kernel.invoke(shellRun, { command }).pipe(withInvocation(agentIn('thread-a', root)))
        const second = yield* kernel.invoke(shellRun, { command }).pipe(withInvocation(agentIn('thread-b', root)))
        // Stripping is untouched: the escapes reach the reader as notifications, never as output bytes.
        assert.deepInclude(first, { stdout: '', stderr: '', exitCode: 0 })
        assert.deepInclude(second, { stdout: '', stderr: '', exitCode: 0 })
        const events = yield* Queue.takeAll(recorded)
        assert.lengthOf(events, 4, 'two launches of one command print two escapes each')
        // Identical text, in two executions: the display is the same and the occurrence is not.
        const launchOf = (thread: string) => events.filter(event => event.subject.thread === thread)
        assert.deepStrictEqual(
          launchOf('thread-a')
            .map(event => [event.title, event.body])
            .sort(),
          launchOf('thread-b')
            .map(event => [event.title, event.body])
            .sort(),
        )
        assert.lengthOf(launchOf('thread-a'), 2)
        const keys = events.map(event => event.dedupeKey ?? '')
        assert.lengthOf(new Set(keys), 4, 'every escape of every execution is addressed on its own')
        for (const key of keys) assert.notInclude(key, command, 'the command text is display, never identity')
      }),
    spawns(2),
  )
})
