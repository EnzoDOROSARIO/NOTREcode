import { assert, describe, it } from '@effect/vitest'
import { dockerComputePlugin } from '@notrecode/compute-docker'
import { Effect, FileSystem, Path, Redacted } from 'effect'
import { computeAdapterDestroy, computeAdapterStart, ComputeFailure } from '../src/contracts.ts'
import { boot, coordinator, platformLayer, type Scratch, scratch } from './harness.ts'

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

/** Writes an executable shell script; it uses builtins and absolute paths only. */
const script = (dir: Scratch, name: string, body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(dir.root, name)
    yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`)
    yield* fs.chmod(file, 0o755)

    return file
  })

/**
 * A docker stand-in: it appends every call line to `log` and answers `rm` with `remove` (a shell snippet ending in an
 * exit), anything else — `run`, `info`, `inspect` — with exit 0 and no output. Nothing starts a container here: a
 * removal's outcome and what the adapter does next is all a test reads.
 */
const fakeDocker = (dir: Scratch, log: string, remove: string) =>
  script(dir, 'docker', [`printf '%s\\n' "$*" >> '${log}'`, 'if [ "$1" = rm ]; then', remove, 'fi', 'exit 0'].join('\n'))

/** No such container as the docker CLI words it: `Error response from daemon: No such container: <name>`, exit 1. */
const noSuchContainer = (name: string, daemonPrefix: boolean) =>
  `printf '%s\\n' '${daemonPrefix ? 'Error response from daemon: ' : ''}No such container: ${name}' >&2; exit 1`

/** A daemon the CLI cannot talk to: the container's absence is unknowable, so the removal failed. */
const daemonRefused = `printf '%s\\n' 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' >&2; exit 1`

const kernelOn = (dir: Scratch, dockerPath: string) =>
  Effect.flatMap(coordinator, fleet => boot({ dir, coordinator: fleet, adapters: [dockerComputePlugin({ dockerPath, image: 'fake-image', hostAlias: null })] }))

const startInput = {
  provider: 'docker',
  machineId: 'm1',
  handle: 'notrecode-compute-m1',
  spec: {},
  coordinatorUrl: 'ws://127.0.0.1:7341',
  token: Redacted.make('one-time-token'),
}

/**
 * `rm --force <exact-name>` has two successful answers and no others: exit 0, the container was removed, and the CLI's
 * own `No such container: <name>` diagnostic, it was already gone. Any other non-zero exit is a failed removal — an
 * unreachable daemon, a permission error, a timeout — and must fail `start` (before it runs a replacement) and
 * `destroy` (which would otherwise record a machine as released while its container stays up).
 */
describe('compute-docker removal outcomes', () => {
  it.live('the daemon-prefixed "No such container" answer counts as removed, and start replaces the container', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const log = path.join(dir.root, 'docker.log')
        const kernel = yield* kernelOn(dir, yield* fakeDocker(dir, log, noSuchContainer('notrecode-compute-m1', true)))
        yield* kernel.invoke(computeAdapterStart, startInput)
        const calls = yield* fs.readFileString(log)
        assert.include(calls, 'rm --force notrecode-compute-m1')
        assert.include(calls, 'run --detach --name notrecode-compute-m1')
      }),
    ),
  )

  it.live('the bare "No such container" answer, with no daemon prefix, is the same absence', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const log = path.join(dir.root, 'docker.log')
        const kernel = yield* kernelOn(dir, yield* fakeDocker(dir, log, noSuchContainer('notrecode-compute-m1', false)))
        yield* kernel.invoke(computeAdapterStart, startInput)
        assert.include(yield* fs.readFileString(log), 'run --detach --name notrecode-compute-m1')
      }),
    ),
  )

  it.live('a daemon error is not an absence: start fails with what to check and never runs a replacement', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const log = path.join(dir.root, 'docker.log')
        const kernel = yield* kernelOn(dir, yield* fakeDocker(dir, log, daemonRefused))
        const error = yield* Effect.flip(kernel.invoke(computeAdapterStart, startInput))
        assert.instanceOf(error, ComputeFailure)
        assert.include(error._tag === 'ComputeFailure' ? error.message : '', 'permission denied')
        assert.include(error._tag === 'ComputeFailure' ? error.hint : '', 'docker info')
        assert.include(error._tag === 'ComputeFailure' ? error.hint : '', 'inspect notrecode-compute-m1')
        const calls = yield* fs.readFileString(log)
        assert.notInclude(calls, 'run')
        assert.deepStrictEqual(calls.trim().split('\n'), ['rm --force notrecode-compute-m1'])
      }),
    ),
  )

  it.live("another container's absence is not this container's absence", () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const log = path.join(dir.root, 'docker.log')
        const kernel = yield* kernelOn(dir, yield* fakeDocker(dir, log, noSuchContainer('notrecode-compute-other', true)))
        const error = yield* Effect.flip(kernel.invoke(computeAdapterStart, startInput))
        assert.strictEqual(error._tag, 'ComputeFailure')
        assert.notInclude(yield* fs.readFileString(log), 'run')
      }),
    ),
  )

  it.live('destroy cannot report success when the removal failed', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const log = path.join(dir.root, 'docker.log')
        const kernel = yield* kernelOn(dir, yield* fakeDocker(dir, log, daemonRefused))
        const error = yield* Effect.flip(kernel.invoke(computeAdapterDestroy, { provider: 'docker', machineId: 'm1', handle: 'notrecode-compute-m1' }))
        assert.strictEqual(error._tag, 'ComputeFailure')
        assert.include(error._tag === 'ComputeFailure' ? error.hint : '', 'docker info')
        assert.deepStrictEqual((yield* fs.readFileString(log)).trim().split('\n'), ['rm --force notrecode-compute-m1'])
      }),
    ),
  )

  it.live('destroy succeeds when the container is already gone', () =>
    live(
      Effect.gen(function* () {
        const dir = yield* scratch
        const path = yield* Path.Path
        const log = path.join(dir.root, 'docker.log')
        const kernel = yield* kernelOn(dir, yield* fakeDocker(dir, log, noSuchContainer('notrecode-compute-m1', true)))
        yield* kernel.invoke(computeAdapterDestroy, { provider: 'docker', machineId: 'm1', handle: 'notrecode-compute-m1' })
      }),
    ),
  )
})
