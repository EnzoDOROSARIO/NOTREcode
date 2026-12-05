import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { processesList, processesStart } from '../src/contracts.ts'
import { processPaths, Registration, supervisorProtocol } from '../src/protocol.ts'
import { installation, kernelWith, nodeCommand, script, shutdown } from './harness.ts'

/**
 * mao-live restarted on a build that speaks supervisor protocol 2 while the protocol-1 supervisor kept running, and every
 * thread showed "The thread's processes could not be read: a supervisor from another maocode build still runs for this
 * home … Run `mao processes shutdown`" until the owner stopped it by hand. That supervisor is this home's own: one that
 * runs nothing is replaced on the next call, and one that runs processes is named with the one action that replaces it.
 *
 * A real supervisor, made to look like an older build by rewriting the protocol in its registration: the `ping` and
 * `shutdown` requests the handover uses are the ones every protocol shares.
 */
const decodeRegistration = Schema.decodeUnknownSync(Schema.fromJsonString(Registration))

const ageRegistration = (home: string) =>
  Effect.gen(function* () {
    const { fs, path } = yield* installation
    const paths = processPaths(path, home)
    const current = decodeRegistration(yield* fs.readFileString(paths.registration))
    yield* fs.writeFileString(paths.registration, JSON.stringify({ ...current, protocol: supervisorProtocol - 1 }))
    return current.pid
  })

const registeredPid = (home: string) =>
  Effect.gen(function* () {
    const { fs, path } = yield* installation
    return decodeRegistration(yield* fs.readFileString(processPaths(path, home).registration))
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
        assert.deepStrictEqual(failure.outdated, { pid: older, protocol: supervisorProtocol - 1, running: 1 })
        assert.include(failure.message, 'runs 1 process')
        assert.include(failure.hint, 'mao processes shutdown --yes')
        assert.strictEqual((yield* registeredPid(home)).pid, older, 'the busy supervisor was not stopped behind the owner')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
