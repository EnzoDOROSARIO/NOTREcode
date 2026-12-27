import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Schedule, Scope } from 'effect'
import { fleetHostTools, fleetToolsUpdate, fleetToolsUpdateAll, fleetToolsUpdateStop, type HostToolsAnswer, type HostToolsUpdate } from '../src/contracts.ts'
import { HostToolChecks } from '../src/host-tool-checks.ts'
import { HostToolUpdates } from '../src/host-tool-updates.ts'
import { makeToolMachine } from '../src/testing.ts'
import { runWorker } from '../src/worker.ts'
import { freeDisk, live, startCluster } from './cluster.ts'

/**
 * Approved updates of tools, on invented machines only: each is a folder of small scripts, and its `cargo` writes the jj
 * it was asked for into that folder. No package manager of the machine that runs the test is ever on their `PATH`.
 */

const versions = { node: '24.22.3', pnpm: '12.23.0', git: '2.56.0', jj: '0.48.0' }
const here: HostToolsAnswer = {
  busy: null,
  steps: [],
  tools: Object.entries(versions).map(([tool, version]) => ({ tool, state: 'installed', version })),
}

/** A machine whose jj 0.47.1 came from cargo; `installs` is what its cargo does when it is asked for a release. */
const cargoMachine = Effect.fn('cargo machine')(function* (installs?: (jj: string) => string) {
  const machine = yield* makeToolMachine()
  const { fs, path, places, root } = machine
  const jj = path.join(root, '.cargo', 'bin', 'jj')
  yield* machine.mark(jj, "#!/bin/sh\necho 'jj 0.47.1'\n")
  yield* fs.chmod(jj, 0o755)
  yield* fs.remove(path.join(places.searchPath, 'jj'))
  yield* fs.symlink(jj, path.join(places.searchPath, 'jj'))
  const log = path.join(root, 'cargo.log')
  const answers = `printf '#!/bin/sh\\necho "jj %s"\\n' "\${3#*@}" > '${jj}'`
  yield* machine.program('cargo', `if [ "$1" != install ]; then echo 'cargo 1.99.0'; exit 0; fi\necho "$*" >> '${log}'\n${installs?.(jj) ?? answers}`)

  return { ...machine, jj, answers, installs: Effect.orElseSucceed(fs.readFileString(log), () => '') }
})

type Machine = Effect.Success<ReturnType<typeof cargoMachine>>

/** Those machines joined to one coordinator, with the checks and the update keeper beside it. */
const setup = Effect.fn('tool updates fixture')(function* (machines: ReadonlyArray<Machine>, diskGib = 64) {
  const cluster = yield* startCluster({ workers: 0 })
  const ids = machines.map((_, index) => `box-${index + 1}`)
  const scopes = yield* Effect.forEach(machines, (machine, index) =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Effect.scope)
      yield* Effect.forkIn(
        runWorker({ ...cluster.join(ids[index] ?? ''), slots: 1, probe: freeDisk(diskGib), toolPlaces: machine.places }).pipe(Scope.provide(scope)),
        scope,
      )
      yield* cluster.coordinator.awaitWorker(ids[index] ?? '')

      return scope
    }),
  )
  const landing = new Set<string>()
  const checks = yield* HostToolChecks.make({
    file: undefined,
    coordinator: cluster.coordinator,
    here: Effect.succeed(here),
    hereName: 'the Mac',
    landingOn: Effect.sync(() => landing),
  })
  const root = machines[0]?.root ?? assert.fail('no machine')
  const file = machines[0]?.path.join(root, 'state', 'tool-updates.json')
  const start = Effect.fnUntraced(function* () {
    const updates = yield* HostToolUpdates.make({ file, coordinator: cluster.coordinator, checks, hereName: 'the Mac', pollMs: 20 })
    const retired = yield* Deferred.make<void>()
    yield* Effect.forkScoped(updates.drive({ retired: Deferred.await(retired) }).pipe(Effect.provideService(Kernel, cluster.kernel)))
    const ask = (every: boolean, approve?: string) =>
      updates.request({ machines: ids.map(id => ({ id, name: id })), every, approve }).pipe(Effect.provideService(Kernel, cluster.kernel))
    const until = (id: string, holds: (update: HostToolsUpdate | undefined) => boolean) =>
      updates.current.pipe(
        Effect.map(current => current.get(id)),
        Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: holds }),
        Effect.timeout('8 seconds'),
      )
    const ended = (id: string) =>
      Effect.map(
        until(id, update => update?.endedAt != null),
        update => update ?? assert.fail(`no update of ${id}`),
      )

    return { updates, ask, until, ended, retire: Deferred.succeed(retired, undefined) }
  })
  const approved = Effect.fnUntraced(function* (keeper: Effect.Success<ReturnType<typeof start>>, every: boolean) {
    const plan = yield* keeper.ask(every)
    assert.isFalse(plan.started)
    const answer = yield* keeper.ask(every, plan.planId)
    assert.isTrue(answer.started, answer.summary)
  })
  // A held machine is held until a time after this one, whatever the clock says.
  const policy = (id: string) => cluster.coordinator.hosts.policy(id, 0)

  return { cluster, checks, landing, start, approved, scopes, policy }
})

describe('an approved update of tools', () => {
  it.live('changes nothing before the approval, then raises the tool, reads it again and lets work in', () =>
    live(
      Effect.gen(function* () {
        const machine = yield* cargoMachine()
        const fleet = yield* setup([machine])
        const keeper = yield* fleet.start()
        const plan = yield* keeper.ask(false)
        assert.isFalse(plan.started)
        assert.strictEqual(yield* machine.installs, '')
        assert.deepStrictEqual(
          plan.machines[0]?.steps.map(({ tool, from, to, by, command, undo }) => [tool, from, to, by, command, undo]),
          [['jj', '0.47.1', '0.48.0', 'notrecode', 'cargo install --locked jj-cli@0.48.0', 'cargo install --locked jj-cli@0.47.1']],
        )
        assert.include(plan.machines[0]?.steps[0]?.rule, 'the Mac')

        const wrong = yield* keeper.ask(false, 'not-this-plan')
        assert.deepStrictEqual([wrong.started, wrong.planId], [false, plan.planId])
        assert.isTrue((yield* keeper.ask(false, plan.planId)).started)
        const done = yield* keeper.ended('box-1')
        assert.deepStrictEqual([done.state, done.steps[0]?.state, done.steps[0]?.found], ['done', 'done', '0.48.0'])
        assert.strictEqual(yield* machine.installs, 'install --locked jj-cli@0.48.0\n')
        // The result is kept before the machine is let go, so a crash between the two never leaves it held.
        yield* keeper.until('box-1', () => !fleet.policy('box-1').updating)
        yield* keeper.updates.stop('box-1')
        assert.strictEqual((yield* keeper.updates.current).size, 0, 'a result stays until it is dismissed')
      }),
    ),
  )

  it.live('one machine waits for a landing and takes no new work meanwhile, and can be cancelled', () =>
    live(
      Effect.gen(function* () {
        const machine = yield* cargoMachine()
        const fleet = yield* setup([machine])
        const keeper = yield* fleet.start()
        fleet.landing.add('box-1')
        yield* fleet.checks.check('box-1', 'person').pipe(Effect.provideService(Kernel, fleet.cluster.kernel))
        fleet.landing.clear()
        yield* keeper.ask(false)
        fleet.landing.add('box-1')
        yield* fleet.approved(keeper, false)
        const waits = yield* keeper.until('box-1', update => update?.sentence != null)
        assert.deepStrictEqual([waits?.state, waits?.sentence], ['waiting', 'Waits: a landing runs on it.'])
        const refused = yield* fleet.cluster.coordinator.admit({ workerId: 'box-1', tool: 'node' }).pipe(Effect.result)
        assert.strictEqual(refused._tag, 'Failure')
        yield* keeper.updates.stop('box-1')
        assert.isUndefined((yield* keeper.updates.current).get('box-1'))
        yield* keeper.until('box-1', () => !fleet.policy('box-1').updating)

        yield* fleet.approved(keeper, false)
        fleet.landing.clear()
        assert.strictEqual((yield* keeper.ended('box-1')).state, 'done')
      }),
    ),
  )

  it.live('every machine: one at a time, a busy one is skipped and says so, a failure ends that one only', () =>
    live(
      Effect.gen(function* () {
        const machines = [yield* cargoMachine(() => "echo 'error: could not compile' >&2; exit 101"), yield* cargoMachine(), yield* cargoMachine()]
        const fleet = yield* setup(machines)
        const keeper = yield* fleet.start()
        yield* keeper.ask(true)
        fleet.landing.add('box-2')
        yield* fleet.approved(keeper, true)
        const [failed, skipped, done] = yield* Effect.forEach(['box-1', 'box-2', 'box-3'], keeper.ended)
        assert.deepStrictEqual([failed?.state, failed?.steps[0]?.state, failed?.steps[0]?.found], ['failed', 'failed', '0.47.1'])
        assert.include(failed?.steps[0]?.problem, 'could not compile')
        assert.deepStrictEqual([skipped?.state, skipped?.sentence, skipped?.steps[0]?.state], ['skipped', 'Skipped: a landing runs on it.', 'not-run'])
        assert.strictEqual(done?.state, 'done')
        assert.strictEqual(yield* machines[1]?.installs ?? Effect.succeed('?'), '')
      }),
    ),
  )

  it.live('a step that ends well but leaves the old version is a failure with the version found', () =>
    live(
      Effect.gen(function* () {
        const fleet = yield* setup([yield* cargoMachine(() => 'exit 0')])
        const keeper = yield* fleet.start()
        yield* fleet.approved(keeper, false)
        const update = yield* keeper.ended('box-1')
        assert.deepStrictEqual([update.state, update.steps[0]?.found], ['failed', '0.47.1'])
      }),
    ),
  )

  it.live('too little free disk stops it in the plan', () =>
    live(
      Effect.gen(function* () {
        const fleet = yield* setup([yield* cargoMachine()], 2)
        const keeper = yield* fleet.start()
        const plan = yield* keeper.ask(false)
        assert.include(plan.machines[0]?.blocked, '2.0 GB are free')
        assert.isFalse((yield* keeper.ask(false, plan.planId)).started)
      }),
    ),
  )

  it.live('a server that restarts during a step reads the machine again before it says anything, and runs nothing twice', () =>
    live(
      Effect.gen(function* () {
        const gate = 'gate'
        const machine: Machine = yield* cargoMachine(jj => {
          const folder = jj.slice(0, jj.indexOf('/.cargo'))
          return `/usr/bin/mkfifo '${folder}/${gate}' && read line < '${folder}/${gate}'; printf '#!/bin/sh\\necho "jj %s"\\n' "\${3#*@}" > '${jj}'`
        })
        const fleet = yield* setup([machine])
        const first = yield* fleet.start()
        yield* fleet.approved(first, false)
        const pipe = machine.path.join(machine.root, gate)
        yield* machine.fs.exists(pipe).pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: exists => exists }), Effect.timeout('8 seconds'))
        yield* first.retire

        const second = yield* fleet.start()
        const unknown = yield* second.until('box-1', update => update !== undefined)
        assert.strictEqual(unknown?.steps[0]?.state, 'unknown')
        yield* machine.fs.writeFileString(pipe, 'go\n')
        const done = yield* second.ended('box-1')
        assert.deepStrictEqual([done.state, done.steps[0]?.found], ['done', '0.48.0'])
        assert.strictEqual((yield* machine.installs).trim().split('\n').length, 1)
      }),
    ),
  )
})

describe('fleet.toolsUpdate', () => {
  it.live('answers the plan, runs the approved one, and fleet.hostTools says how it went', () =>
    live(
      Effect.gen(function* () {
        const machine = yield* cargoMachine()
        yield* machine.fs.writeFileString(machine.jj, "#!/bin/sh\necho 'jj 0.1.0'\n")
        const cluster = yield* startCluster({ workers: 1, toolPlaces: machine.places })
        const plan = yield* cluster.kernel.invoke(fleetToolsUpdate, { host: 'worker-1' })
        const all = yield* cluster.kernel.invoke(fleetToolsUpdateAll, {})
        assert.strictEqual(all.planId, plan.planId)
        assert.isTrue((yield* cluster.kernel.invoke(fleetToolsUpdate, { host: 'worker-1', approve: plan.planId })).started)
        const report = yield* cluster.kernel.invoke(fleetHostTools, { host: 'worker-1' }).pipe(
          Effect.map(({ hosts }) => hosts[0]),
          Effect.repeat({
            schedule: Schedule.spaced('10 millis'),
            until: each => each?.update?.endedAt != null && each.tools.some(tool => tool.tool === 'jj' && tool.version !== '0.1.0'),
          }),
          Effect.timeout('8 seconds'),
        )
        assert.strictEqual(report?.update?.state, 'done')
        const { summary } = yield* cluster.kernel.invoke(fleetToolsUpdateStop, {})
        assert.include(summary, 'dismissed 1 result')
        const unknown = yield* cluster.kernel.invoke(fleetToolsUpdate, { host: 'nobody' }).pipe(Effect.flip)
        assert.include(unknown.message, 'nobody')
      }),
    ),
  )
})
