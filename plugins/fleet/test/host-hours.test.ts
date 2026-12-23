import { assert, describe, it } from '@effect/vitest'
import { DateTime, Effect, FileSystem, Path, PubSub } from 'effect'
import { vi } from 'vitest'
import { HostHours } from '../src/allowed-hours.ts'
import { fleetHostForget, fleetHosts, fleetHostSet, fleetRun } from '../src/contracts.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { live, startCluster, waitForEmptyRunDirectories } from './cluster.ts'

/**
 * A machine somebody else uses in the daytime works only in its allowed hours: placement skips it outside them, work that
 * could run past their end is not started there, and work that is there at the end stops. Each case is a real worker.
 */

const minute = 60_000
const wall = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at)).slice(11, 16)
/** Hours that started `from` minutes from now and end `to` minutes from now, every day. */
const hoursAround = (from: number, to: number) => {
  const now = DateTime.toEpochMillis(DateTime.nowUnsafe())
  return { days: HostHours.days, from: wall(now + from * minute), to: wall(now + to * minute), timeZone: 'UTC' }
}

describe('the allowed hours of a host', () => {
  // 20 s: two in-process workers on a real coordinator; each placement runs `true` in a real shell.
  it.live(
    'outside them it takes no work, says when they are, and takes work again once they are lifted',
    () =>
      live(
        Effect.gen(function* () {
          const { kernel } = yield* startCluster({ workers: 2 })
          const hours = hoursAround(120, 180)
          const set = yield* kernel.invoke(fleetHostSet, { host: 'worker-1', hours })
          assert.deepInclude(set.hours, { allowed: hours, open: false, since: null })
          assert.isAbove(set.hours?.changesAt ?? 0, set.lastSeenAt)

          const auto = yield* kernel.invoke(fleetRun, { command: 'true', placement: 'remote' })
          assert.strictEqual(auto.placement.workerId, 'worker-2', 'auto placement skips a host outside its hours')
          const named = yield* Effect.flip(kernel.invoke(fleetRun, { command: 'true', workerId: 'worker-1' }))
          if (named._tag !== 'PlacementFailed') return assert.fail(`expected PlacementFailed, got ${named._tag}`)
          assert.include(named.message, 'worker worker-1 is outside its allowed hours')
          assert.include(named.hint, '`notre fleet hours worker-1 --always`')

          const renamed = yield* kernel.invoke(fleetHostSet, { host: 'worker-1', name: 'Family Mac' })
          assert.deepStrictEqual(renamed.hours?.allowed, hours, 'another change keeps them')
          const lifted = yield* kernel.invoke(fleetHostSet, { host: 'worker-1', hours: null })
          assert.isNull(lifted.hours)
          const back = yield* kernel.invoke(fleetRun, { command: 'true', workerId: 'worker-1' })
          assert.strictEqual(back.placement.workerId, 'worker-1')
        }),
      ),
    20_000,
  )

  // 20 s: one in-process worker on a real coordinator.
  it.live(
    'inside them it takes only work that must end before they do',
    () =>
      live(
        Effect.gen(function* () {
          const { coordinator, kernel } = yield* startCluster({ workers: 1 })
          yield* kernel.invoke(fleetHostSet, { host: 'worker-1', hours: hoursAround(-60, 20) })
          const short = yield* kernel.invoke(fleetRun, { command: 'true', workerId: 'worker-1', timeoutMs: 5 * minute })
          assert.strictEqual(short.placement.workerId, 'worker-1')

          const named = yield* Effect.flip(kernel.invoke(fleetRun, { command: 'true', workerId: 'worker-1', timeoutMs: 60 * minute }))
          if (named._tag !== 'PlacementFailed') return assert.fail(`expected PlacementFailed, got ${named._tag}`)
          assert.match(named.message, /worker worker-1 may run work for (?:18|19|20) more min, and this work may take 60 min/u)
          assert.include(named.hint, 'pass a shorter timeoutMs')
          const auto = yield* Effect.flip(kernel.invoke(fleetRun, { command: 'true', placement: 'remote', timeoutMs: 60 * minute }))
          assert.include(auto.message, 'outside its allowed hours, or they end before this work could')

          const fs = yield* FileSystem.FileSystem
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-hours-' })
          const snapshot = yield* takeSnapshot(root)
          const placed = yield* Effect.flip(coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-a', epoch: 1, snapshot }))
          assert.deepInclude(placed, { _tag: 'WorkspaceRefusal', reason: 'limited-hours' })
        }),
      ),
    20_000,
  )

  // 20 s: one in-process worker running a real test file that would take a minute.
  it.live(
    'a shard or a command still running at their end is stopped by the worker, which frees the slot',
    () =>
      live(
        Effect.gen(function* () {
          const { coordinator, kernel, homes } = yield* startCluster({ workers: 1 })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-hours-' })
          yield* fs.writeFileString(path.join(root, 'slow.test.mjs'), 'setTimeout(() => {}, 60_000)\n')
          const snapshot = yield* takeSnapshot(root)
          yield* coordinator.syncSnapshot('worker-1', snapshot)

          // Hours end on a whole minute: the date stands one second before one, while timers stay real.
          yield* Effect.acquireRelease(
            Effect.sync(() => vi.useFakeTimers({ toFake: ['Date'], now: DateTime.makeUnsafe('2026-12-23T07:59:59Z').epochMilliseconds })),
            () => Effect.sync(() => vi.useRealTimers()),
          )
          yield* kernel.invoke(fleetHostSet, { host: 'worker-1', hours: { days: HostHours.days, from: '00:00', to: '08:00', timeZone: 'UTC' } })
          const events = yield* PubSub.subscribe(coordinator.events)
          const stopped = yield* Effect.flip(
            coordinator.runShard({ workerId: 'worker-1', snapshotId: snapshot.id, shard: 0, attempt: 0, files: ['slow.test.mjs'] }),
          )
          assert.strictEqual(stopped._tag, 'WorkerUnavailable')
          assert.include(stopped.message, 'worker-1 is outside its allowed hours, so its work stopped there')
          while (coordinator.outstanding('worker-1') > 0) yield* PubSub.take(events)
          const command = yield* coordinator.runCommand({ workerId: 'worker-1', snapshotId: snapshot.id, command: 'sleep 60', cwd: '.', timeoutMs: undefined })
          assert.strictEqual(command.status, 'timedOut', 'a command nobody gave a timeout ends with the hours')
          // A command's folder goes once nothing runs in it, so a shard only the coordinator gave up on would keep it.
          yield* waitForEmptyRunDirectories(path.join(homes, 'worker-1', 'runs'))

          vi.setSystemTime(DateTime.makeUnsafe('2026-12-23T08:00:00Z').epochMilliseconds)
          const late = yield* Effect.flip(
            coordinator.runShard({ workerId: 'worker-1', snapshotId: snapshot.id, shard: 0, attempt: 1, files: ['slow.test.mjs'] }),
          )
          assert.strictEqual(late._tag, 'WorkerUnavailable')
        }),
      ),
    20_000,
  )

  // 20 s: one in-process worker, and a host a person named before it ever joined.
  it.live(
    'a host can have hours before it joins, and forgetting it names them',
    () =>
      live(
        Effect.gen(function* () {
          const { kernel } = yield* startCluster({ workers: 1 })
          const hours = { days: HostHours.days, from: '00:00', to: '08:00', timeZone: 'Europe/Paris' }
          yield* kernel.invoke(fleetHostSet, { host: 'family-mac', hours })
          const { hosts } = yield* kernel.invoke(fleetHosts, {})
          assert.deepStrictEqual(hosts.find(host => host.id === 'family-mac')?.hours?.allowed, hours)
          assert.isNull(hosts.find(host => host.id === 'worker-1')?.hours)
          const preview = yield* kernel.invoke(fleetHostForget, { host: 'family-mac' })
          assert.include(preview.summary, 'llowed 00:00–08:00')
        }),
      ),
    20_000,
  )
})
