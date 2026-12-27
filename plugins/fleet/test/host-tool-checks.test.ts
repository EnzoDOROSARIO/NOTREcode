import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { DateTime, Deferred, Effect, Exit, Schedule, Scope } from 'effect'
import { HostHours } from '../src/allowed-hours.ts'
import { fleetDrain, fleetHostForget, fleetHostSet, fleetHostTools, fleetReadHost, type HostToolsAnswer } from '../src/contracts.ts'
import { HostToolChecks } from '../src/host-tool-checks.ts'
import { HostToolsRead } from '../src/host-tools-read.ts'
import { makeToolMachine } from '../src/testing.ts'
import { runWorker } from '../src/worker.ts'
import { freeDisk, live, startCluster } from './cluster.ts'

/**
 * A fleet machine says which tools it has when it joins, when a person looks and at a low rate, and never while a landing
 * or a test run uses it. The machine that named this: its jj was one release behind the others, above every floor, and
 * each preflight sent to it from the laptop failed there.
 */

const here: HostToolsAnswer = {
  busy: null,
  steps: [],
  tools: Object.entries({ node: '24.22.3', pnpm: '12.23.0', git: '2.56.0', jj: '0.48.0' }).map(([tool, version]) => ({ tool, state: 'installed', version })),
}

/** One real worker on the machine above and a keeper beside its coordinator. */
const setup = Effect.fn('tool checks fixture')(function* (landing: Set<string> = new Set()) {
  const machine = yield* makeToolMachine()
  const cluster = yield* startCluster({ workers: 1, toolPlaces: machine.places })
  const file = machine.path.join(machine.root, 'state', 'fleet', 'host-tools.json')
  const open = HostToolChecks.make({
    file,
    coordinator: cluster.coordinator,
    here: Effect.succeed(here),
    hereName: 'the Mac',
    landingOn: Effect.sync(() => landing),
  })
  const checks = yield* open
  const check = (reason: 'person' | 'look' | 'automatic') => checks.check('worker-1', reason).pipe(Effect.provideService(Kernel, cluster.kernel))
  const reportFrom = (from: typeof checks) => Effect.map(from.report([{ id: 'worker-1', name: 'Tower' }]), ([report]) => report ?? assert.fail('no report'))

  return { machine, cluster, checks, check, open, reportFrom, report: reportFrom(checks), landing }
})

const findings = (report: { readonly tools: ReadonlyArray<{ readonly tool: string; readonly finding: string }> }) =>
  Object.fromEntries(report.tools.map(tool => [tool.tool, tool.finding]))

describe('the tools of a fleet machine', () => {
  it.live('are read from the machine and compared with this one, and survive a restart of the server', () =>
    live(
      Effect.gen(function* () {
        const fleet = yield* setup()
        const before = yield* fleet.report
        assert.deepStrictEqual([before.checkedAt, before.tools.length, before.waiting], [null, 0, null])

        yield* fleet.check('automatic')
        const report = yield* fleet.report
        assert.deepStrictEqual(findings(report), {
          node: 'ok',
          pnpm: 'ok',
          git: 'ok',
          jj: 'older-than-here',
          flock: 'missing',
          perl: 'ok',
          chromium: 'ok',
          bun: 'not-needed',
          'free disk': 'ok',
        })
        assert.include(report.tools.find(tool => tool.tool === 'jj')?.sentence, 'jj 0.47.1 is older than the 0.48.0 on the Mac')
        for (const tool of report.tools) if (tool.severity !== 'none') assert.isNotNull(tool.next, `${tool.tool} names a next step`)

        const reopened = yield* fleet.reportFrom(yield* fleet.open)
        assert.deepStrictEqual(reopened, report, 'the last known answer and this machine’s versions come from the file')
      }),
    ),
  )

  it.live('are not asked for while a landing, a test run or fleet work uses it, and the last known answer stays', () =>
    live(
      Effect.gen(function* () {
        const fleet = yield* setup()
        const { machine, cluster, landing } = fleet
        yield* fleet.check('person')
        const known = yield* fleet.report
        const waits = Effect.gen(function* () {
          yield* fleet.check('person')
          const report = yield* fleet.report
          assert.deepStrictEqual([report.checkedAt, report.tools], [known.checkedAt, known.tools])

          return report.waiting?.cause
        })

        landing.add('worker-1')
        assert.strictEqual(yield* waits, 'landing', 'the landing queue names it')
        landing.clear()

        const gate = machine.path.join(machine.places.gateLock, 'pid')
        yield* machine.mark(gate, String(globalThis.process.pid))
        assert.strictEqual(yield* waits, 'landing', 'a gate holds its lock')
        yield* machine.fs.remove(gate)

        const state = machine.path.join(machine.places.testRuns, 'a1', 'state')
        yield* machine.mark(state, 'running\n')
        assert.strictEqual(yield* waits, 'tests')
        yield* machine.mark(state, 'done\n')

        const admission = yield* cluster.coordinator.admit({ workerId: 'worker-1', tool: 'node' })
        assert.strictEqual(yield* waits, 'fleet-work')
        yield* cluster.coordinator.releaseAdmission(admission.ticket)

        yield* fleet.check('person')
        assert.isNull((yield* fleet.report).waiting)
      }),
    ),
  )

  it.live('are left alone on a paused machine until a person asks, and outside its hours altogether', () =>
    live(
      Effect.gen(function* () {
        const fleet = yield* setup()
        yield* fleet.cluster.kernel.invoke(fleetHostSet, { host: 'worker-1', pauseMinutes: 0 })
        yield* fleet.check('automatic')
        assert.strictEqual((yield* fleet.report).waiting?.cause, 'paused')
        yield* fleet.check('person')
        assert.isNotNull((yield* fleet.report).checkedAt)

        // One minute a day, on the far side of the clock from now.
        const hour = (DateTime.toPartsUtc(DateTime.nowUnsafe()).hour + 12) % 24
        const at = (minute: string) => `${String(hour).padStart(2, '0')}:${minute}`
        yield* fleet.cluster.kernel.invoke(fleetHostSet, {
          host: 'worker-1',
          resume: true,
          hours: { days: HostHours.days, from: at('00'), to: at('01'), timeZone: 'UTC' },
        })
        yield* fleet.check('person')
        assert.strictEqual((yield* fleet.report).waiting?.cause, 'hours')
      }),
    ),
  )

  it.live('take no slot while they are read, so work sent there meanwhile is not refused', () =>
    live(
      Effect.gen(function* () {
        const fleet = yield* setup()
        const { machine, cluster } = fleet
        const gate = machine.path.join(machine.root, 'gate')
        yield* machine.program('git', `/usr/bin/mkfifo '${gate}' && read line < '${gate}'; echo 'git version 2.56.0'`)
        const done = yield* Deferred.make<void>()
        yield* Effect.forkScoped(Effect.andThen(fleet.check('person'), Deferred.succeed(done, undefined)))
        yield* machine.fs.exists(gate).pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: exists => exists }), Effect.timeout('5 seconds'))
        assert.isTrue((yield* fleet.report).checking)
        const admission = yield* cluster.coordinator.admit({ workerId: 'worker-1', tool: 'node' })
        assert.strictEqual(admission.workerId, 'worker-1')
        yield* machine.fs.writeFileString(gate, 'go\n')
        yield* Deferred.await(done)
      }),
    ),
  )
})

describe('fleet host tools places', () => {
  it('takes the gate lock and shard folders from the environment, falling back to the two /tmp paths', () => {
    const fromEnv = HostToolsRead.places(
      { NOTRECODE_TEST_DETACHED_GATE_LOCK: '/var/tmp/gate', NOTRECODE_TEST_DETACHED_GATE_SHARDS: '/var/tmp/shards' },
      'system',
    )
    assert.deepStrictEqual([fromEnv.gateLock, fromEnv.gateShards], ['/var/tmp/gate', '/var/tmp/shards'])
    const fallback = HostToolsRead.places({}, 'system')
    assert.deepStrictEqual([fallback.gateLock, fallback.gateShards], ['/tmp/land-git.lock', '/tmp/land-shard-gates'])
  })
})

describe('fleet.hostTools', () => {
  it.live('reads a machine that joins on its own, answers a person’s check, and forgets it with the host', () =>
    live(
      Effect.gen(function* () {
        const machine = yield* makeToolMachine()
        const cluster = yield* startCluster({ workers: 0, toolCheckMinutes: 360 })
        const scope = yield* Scope.make()
        yield* Effect.forkIn(
          runWorker({ ...cluster.join('tower'), slots: 1, probe: freeDisk(64), toolPlaces: machine.places }).pipe(Scope.provide(scope)),
          scope,
        )
        yield* cluster.coordinator.awaitWorker('tower')
        const read = Effect.map(cluster.kernel.invoke(fleetHostTools, { host: 'tower' }), ({ hosts }) => hosts[0] ?? assert.fail('no tower'))
        const first = yield* read.pipe(
          Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: report => report.checkedAt !== null }),
          Effect.timeout('8 seconds'),
        )
        assert.strictEqual(first.tools.find(tool => tool.tool === 'jj')?.version, '0.47.1')
        assert.strictEqual(findings(first)['jj'], 'unknown', 'this machine’s own jj was not read here, so nothing is called older')

        yield* machine.program('jj', "echo 'jj 0.48.0'")
        const again = yield* cluster.kernel.invoke(fleetHostTools, { host: 'tower', check: 'now' })
        assert.strictEqual(again.hosts[0]?.tools.find(tool => tool.tool === 'jj')?.version, '0.48.0')

        const unknown = yield* cluster.kernel.invoke(fleetHostTools, { host: 'nobody' }).pipe(Effect.flip)
        assert.include(unknown.message, 'nobody')

        yield* cluster.kernel.invoke(fleetDrain, { workerId: 'tower', confirm: true })
        yield* Scope.close(scope, Exit.void)
        assert.strictEqual((yield* read).waiting?.cause, 'offline')
        assert.isNotEmpty((yield* read).tools, 'an absent machine keeps its last known tools')
        yield* cluster.kernel.invoke(fleetHostForget, { host: 'tower', confirm: true })
        yield* cluster.kernel.invoke(fleetHostSet, { host: 'tower' })
        assert.isNull((yield* read).checkedAt)
      }),
    ),
  )

  it.live('the worker answers the raw reading, so a tool that says no version is unreadable and not missing', () =>
    live(
      Effect.gen(function* () {
        const machine = yield* makeToolMachine()
        yield* machine.program('git', 'echo broken; exit 1')
        const cluster = yield* startCluster({ workers: 1, toolPlaces: machine.places })
        const answer = yield* cluster.kernel.invoke(fleetReadHost, { worker: 'worker-1', ask: { _tag: 'Tools', here: [] } })
        if (answer._tag !== 'Tools') return assert.fail(answer._tag)
        assert.strictEqual(answer.tools.find(tool => tool.tool === 'git')?.state, 'unreadable')
        assert.strictEqual(answer.tools.find(tool => tool.tool === 'flock')?.state, 'missing')
      }),
    ),
  )
})
