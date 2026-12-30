import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Exit, Fiber, Path, Queue, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  processesInput,
  processesList,
  processesPrepare,
  processesReplaceIdle,
  processesRestart,
  processesStart,
  processesStop,
  processesWatch,
} from '../src/contracts.ts'
import { supervisorControl } from '../src/control.ts'
import { processPaths, Registration, supervisorProtocol } from '../src/protocol.ts'
import { installation, kernelWith, nodeCommand, script, shutdown, waitForLog } from './harness.ts'

/**
 * notre-live restarted on a build that speaks supervisor protocol 2 while the protocol-1 supervisor kept running, and every
 * thread showed "The thread's processes could not be read: a supervisor from another notrecode build still runs for this
 * home … Run `notre processes shutdown`" until the owner stopped it by hand. That supervisor is this home's own: one that
 * runs nothing is replaced on the next call, and one that runs processes is named with the one action that replaces it.
 * On the same protocol it is used as it is, and only a start replaces one that runs nothing.
 *
 * A real supervisor, made to look like an older build by rewriting its registration: the protocol, or only the build
 * id (notre-live 2026-12-06: same protocol, older code, so the HOME fix never reached a new shell). The `ping` and
 * `shutdown` requests the handover uses are the ones every protocol shares.
 */
const decodeRegistration = Schema.decodeUnknownSync(Schema.fromJsonString(Registration))

const ageRegistration = (
  home: string,
  older: { readonly protocol: number } | { readonly build: string; readonly idleShutdown?: undefined } = { protocol: supervisorProtocol - 1 },
) =>
  Effect.gen(function* () {
    const { fs, path } = yield* installation
    const paths = processPaths(path, home)
    const current = decodeRegistration(yield* fs.readFileString(paths.registration))
    yield* fs.writeFileString(paths.registration, JSON.stringify({ ...current, ...older }))

    return current.pid
  })

const registeredPid = (home: string) =>
  Effect.gen(function* () {
    const { fs, path } = yield* installation

    return decodeRegistration(yield* fs.readFileString(processPaths(path, home).registration))
  })

/** A contender may still be exiting after losing the lock. Only the scratch home's live PIDs leave this read. */
const liveSupervisors = (home: string, pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const rows = yield* spawner.string(ChildProcess.make('ps', ['-ax', '-ww', '-o', 'pid=,stat=,command='], { stdin: 'ignore' }))
    // The launcher passes the absolute home. After boot daemon.ts retains only its unique basename in argv.
    const scratch = (yield* Path.Path).basename(home)

    return rows.split('\n').flatMap(row => {
      const [, id, state = '', command = ''] = /^\s*(\d+)\s+(\S+)\s+(.*)$/u.exec(row) ?? []

      const ownsHome = command.split(/\s+/u).some(arg => arg === home || arg === scratch)
      return id !== undefined && !state.startsWith('Z') && ownsHome ? [Number(id)] : []
    })
  }).pipe(Effect.repeat({ until: ids => ids.length === 1 && ids[0] === pid, schedule: Schedule.spaced('50 millis'), times: 100 }))

const replaceIdleAnswers = (kernel: KernelShape) =>
  kernel.stream(processesReplaceIdle, {}).pipe(
    Stream.runCollect,
    Effect.map(collected => [...collected].map(item => item.replaced)),
  )

describe('the supervisor made ready before a press', () => {
  // 30 s: two real clients race one supervisor start on the same home.
  it.live(
    'concurrent prepares from two kernels leave one live supervisor and a later prepare keeps its pid',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const first = yield* kernelWith(home)
        const second = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(first))
        yield* Effect.addFinalizer(() => shutdown(second))

        const answers = yield* Effect.forEach([first, second, first, second, first, second], kernel => kernel.invoke(processesPrepare, {}), {
          concurrency: 'unbounded',
        })
        assert.deepStrictEqual(answers, [{}, {}, {}, {}, {}, {}])
        const registration = yield* registeredPid(home)
        assert.strictEqual(registration.protocol, supervisorProtocol)
        assert.deepStrictEqual(yield* liveSupervisors(home, registration.pid), [registration.pid])
        assert.deepStrictEqual(yield* first.invoke(processesPrepare, {}), {})
        assert.strictEqual((yield* registeredPid(home)).pid, registration.pid)
        assert.deepStrictEqual(yield* liveSupervisors(home, registration.pid), [registration.pid])
        assert.deepStrictEqual(yield* first.invoke(processesList, {}), [])
        assert.deepStrictEqual(yield* second.invoke(processesList, {}), [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // 30 s: one real idle supervisor stops and a current one starts in its place.
  it.live(
    'replaceIdle replaces an idle supervisor of another build with one of this build',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        yield* kernel.invoke(processesPrepare, {})
        const before = yield* registeredPid(home)
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000' })

        assert.deepStrictEqual(yield* replaceIdleAnswers(kernel), [true])
        const after = yield* registeredPid(home)
        assert.notStrictEqual(after.pid, older, 'a current supervisor took the idle one’s place')
        assert.notStrictEqual(after.pid, before.pid)
        assert.strictEqual(after.build, before.build)
        assert.strictEqual(after.protocol, supervisorProtocol)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // 30 s: a real process is started and the idle supervisor is left alone.
  it.live(
    'replaceIdle leaves a supervisor that runs a process alone, and the process keeps running',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000' })

        assert.deepStrictEqual(yield* replaceIdleAnswers(kernel), [false])
        assert.strictEqual((yield* registeredPid(home)).pid, older)
        const listed = yield* kernel.invoke(processesList, {})
        assert.deepStrictEqual(
          listed.map(each => [each.name, each.status]),
          [['dev', 'running']],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // A terminal at its prompt runs nothing a person sees, but closing its supervisor would close the person's shell.
  it.live(
    'replaceIdle leaves a supervisor alone while a terminal is open, even one quiet at its prompt',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { directory } = yield* script('')
        yield* kernel.invoke(processesStart, { name: 'shell', command: 'exec sh', cwd: directory, terminal: { cols: 80, rows: 24 } })
        yield* kernel.invoke(processesInput, { name: 'shell', data: 'echo "quiet $((40+2))"\r' })
        assert.isTrue(yield* waitForLog(kernel, 'shell', 'quiet 42'))
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000' })

        assert.deepStrictEqual(yield* replaceIdleAnswers(kernel), [false])
        assert.strictEqual((yield* registeredPid(home)).pid, older)
        const listed = yield* kernel.invoke(processesList, {})
        assert.deepStrictEqual(
          listed.map(each => [each.name, each.status]),
          [['shell', 'running']],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'replaceIdle starts no supervisor when none runs',
    () =>
      Effect.gen(function* () {
        const { home, fs, path } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const paths = processPaths(path, home)

        assert.deepStrictEqual(yield* replaceIdleAnswers(kernel), [false])
        assert.isFalse(yield* fs.exists(paths.registration))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // 30 s: an idle supervisor is stopped and replaced while reads keep coming to the same client.
  it.live(
    'reads through one kernel during a replaceIdle wait for the new supervisor instead of failing',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        yield* kernel.invoke(processesPrepare, {})
        yield* ageRegistration(home, { build: 'source-0000000000000000' })
        // A read keeps the aged supervisor in this client (`kept`), the path that must not reach one that is stopping.
        yield* kernel.invoke(processesList, {})
        const done = yield* Deferred.make<void>()

        const replaced = yield* Effect.forkScoped(replaceIdleAnswers(kernel).pipe(Effect.tap(() => Deferred.succeed(done, undefined).pipe(Effect.orDie))))
        yield* Effect.yieldNow
        const reads = yield* Effect.forEach(
          Array.from({ length: 32 }, () => 0),
          () => Effect.exit(kernel.invoke(processesList, {})),
          { concurrency: 8 },
        )
        const failed = reads.filter(Exit.isFailure)
        assert.lengthOf(failed, 0, `a read during replaceIdle failed: ${failed.map(exit => String(exit.cause)).join(' | ')}`)
        assert.deepStrictEqual(yield* Fiber.join(replaced), [true])
        yield* Deferred.await(done)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})

describe('a supervisor an older build left running', () => {
  // 30 s: two real supervisors start one after the other.
  it.live(
    'is replaced on the next call when it runs no process',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        yield* kernel.invoke(processesList, {})
        const older = yield* ageRegistration(home)

        const listed = yield* kernel.invoke(processesList, {})
        assert.deepStrictEqual(listed, [])
        const current = yield* registeredPid(home)
        assert.notStrictEqual(current.pid, older, 'a new supervisor took over')
        assert.strictEqual(current.protocol, supervisorProtocol)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'that still runs a process is left running and named with the action that replaces it',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })
        const older = yield* ageRegistration(home)

        const failure = yield* Effect.flip(kernel.invoke(processesList, {}))
        if (failure._tag !== 'SupervisorUnavailable') return assert.fail(`expected SupervisorUnavailable, got ${failure._tag}`)
        assert.strictEqual(failure.outdated?.pid, older)
        assert.strictEqual(failure.outdated?.protocol, supervisorProtocol - 1)
        assert.strictEqual(failure.outdated?.running, 1)
        assert.include(failure.message, 'runs 1 process')
        assert.include(failure.hint, 'notre processes shutdown --yes')
        assert.strictEqual((yield* registeredPid(home)).pid, older, 'the busy supervisor was not stopped behind the owner')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'from another build on the same protocol answers a read as it is, and is replaced by the next start when it runs nothing',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        yield* kernel.invoke(processesList, {})
        const current = yield* registeredPid(home)
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000' })

        assert.deepStrictEqual(yield* kernel.invoke(processesList, {}), [])
        assert.strictEqual((yield* registeredPid(home)).pid, older, 'a read stops no supervisor')

        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        const started = yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })
        assert.strictEqual(started.status, 'running')
        const replaced = yield* registeredPid(home)
        assert.notStrictEqual(replaced.pid, older, 'new work runs current code')
        assert.strictEqual(replaced.build, current.build)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'from another build on the same protocol that runs a process starts the next one beside it',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000' })

        yield* kernel.invoke(processesStart, { name: 'other', command: nodeCommand(file), cwd: directory })
        const listed = yield* kernel.invoke(processesList, {})
        assert.deepStrictEqual(listed.map(each => [each.name, each.status]).toSorted(), [
          ['dev', 'running'],
          ['other', 'running'],
        ])
        assert.strictEqual((yield* registeredPid(home)).pid, older)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'too old to check for itself that nothing runs is not stopped for a start',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        yield* kernel.invoke(processesList, {})
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000', idleShutdown: undefined })

        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })
        assert.strictEqual((yield* registeredPid(home)).pid, older)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // One from before that check may stay for days while a page is open, so all a page does goes through it.
  it.live(
    'too old to check for itself that nothing runs still lists, starts, restarts, stops, types and tells of changes',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { file, directory } = yield* script("console.log('ready'); setInterval(() => {}, 1000)")
        yield* kernel.invoke(processesList, {})
        const older = yield* ageRegistration(home, { build: 'source-0000000000000000', idleShutdown: undefined })
        const states = Effect.map(kernel.invoke(processesList, {}), listed => listed.map(each => [each.name, each.status]).toSorted())
        const changes = yield* Queue.unbounded<number>()
        yield* Effect.forkScoped(Stream.runForEach(kernel.stream(processesWatch, {}), change => Queue.offer(changes, change.at)))

        const dev = yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })
        yield* Queue.take(changes)
        yield* kernel.invoke(processesStart, { name: 'shell', command: 'exec sh', cwd: directory, terminal: { cols: 80, rows: 24 } })
        assert.deepStrictEqual(yield* states, [
          ['dev', 'running'],
          ['shell', 'running'],
        ])
        assert.isTrue(yield* waitForLog(kernel, 'dev', 'ready'))
        yield* kernel.invoke(processesInput, { name: 'shell', data: 'echo "ok $((40+2))"\r' })
        assert.isTrue(yield* waitForLog(kernel, 'shell', 'ok 42'))
        const restarted = yield* kernel.invoke(processesRestart, { name: 'dev' })
        assert.strictEqual(restarted.status, 'running')
        assert.notStrictEqual(restarted.pid, dev.pid)
        yield* kernel.invoke(processesStop, { name: 'dev' })
        yield* kernel.invoke(processesStop, { name: 'shell' })
        assert.deepStrictEqual(yield* states, [
          ['dev', 'stopped'],
          ['shell', 'stopped'],
        ])
        yield* kernel.invoke(processesStart, { name: 'late', command: nodeCommand(file), cwd: directory })
        assert.strictEqual((yield* registeredPid(home)).pid, older, 'one supervisor served it all')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // The client that replaces a supervisor counts, then asks it to stop: two requests, and a start of another client can
  // land between them. The process it started was stopped with the supervisor (2 of 59 tries, 2026-12-25).
  it.live(
    'stays when a process started after it was counted idle',
    () =>
      Effect.gen(function* () {
        const { home, fs, path } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        yield* kernel.invoke(processesList, {})
        const control = supervisorControl(fs, processPaths(path, home))
        assert.strictEqual((yield* control.ping())?.running, 0)
        yield* kernel.invoke(processesStart, { name: 'dev', command: nodeCommand(file), cwd: directory })

        const answer = yield* control.exchange({ op: 'shutdown', input: { idleOnly: true } }, { timeoutMs: 5_000 })
        assert.deepStrictEqual(JSON.parse(answer.value ?? ''), { stopped: [], running: 1 })
        const listed = yield* kernel.invoke(processesList, {})
        assert.deepStrictEqual(
          listed.map(each => [each.name, each.status]),
          [['dev', 'running']],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'does not stop a process whose start it reads together with the question to stop',
    () =>
      Effect.gen(function* () {
        const { home, fs, path } = yield* installation
        const kernel = yield* kernelWith(home)
        yield* Effect.addFinalizer(() => shutdown(kernel))
        const { file, directory } = yield* script('setInterval(() => {}, 1000)')
        const paths = processPaths(path, home)
        const control = supervisorControl(fs, paths)
        const until = (ready: Effect.Effect<boolean, unknown>) =>
          ready.pipe(Effect.repeat({ until: Boolean, schedule: Schedule.spaced('10 millis'), times: 500 }), Effect.map(assert.isTrue))
        // A process that takes its time to end keeps the supervisor from reading requests, so the next two come together.
        yield* kernel.invoke(processesStart, {
          name: 'slow',
          command: "trap ': > stopping; while [ ! -e go ]; do sleep 0.05; done; exit 0' TERM; while :; do sleep 0.05; done",
          cwd: directory,
        })
        const stopping = yield* Effect.forkScoped(control.exchange({ op: 'stop', input: { name: 'slow', timeoutMs: 15_000 } }, { timeoutMs: 20_000 }))
        yield* until(fs.exists(path.join(directory, 'stopping')))
        const asked = yield* Effect.forkScoped(control.exchange({ op: 'shutdown', input: { idleOnly: true } }, { timeoutMs: 20_000 }))
        const start = {
          name: 'dev',
          command: nodeCommand(file),
          cwd: directory,
          thread: null,
          env: {},
          ports: {},
          restart: { policy: 'never', maxRestarts: 3 },
          terminal: null,
        }
        const started = yield* Effect.forkScoped(control.exchange({ op: 'start', input: start }, { timeoutMs: 20_000 }))
        yield* until(Effect.map(fs.readDirectory(paths.control), entries => entries.filter(entry => entry.endsWith('.req')).length === 3))
        yield* fs.writeFileString(path.join(directory, 'go'), '')
        yield* Fiber.join(stopping)
        yield* Fiber.join(asked)

        // Starts the next supervisor when this one stopped; it finds the start that was left for it.
        yield* kernel.invoke(processesList, {})
        assert.isTrue((yield* Fiber.join(started)).ok)
        const dev = (yield* kernel.invoke(processesList, {})).find(each => each.name === 'dev')
        assert.strictEqual(dev?.status, 'running')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
