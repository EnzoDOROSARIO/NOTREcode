import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import type { CheckDefinition } from '@notrecode/project-checks/contracts'
import { Effect, Fiber, FileSystem, Path, Schedule, Stream } from 'effect'
import { type IntegrationEntry, type IntegrationQueueOptions, integrationsEnqueue, integrationsWatch } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, platform, preparedThread } from './harness.ts'

/**
 * One host, two installations: the queue's `integration-queue.hostLockPath` is the one path every participating
 * installation on that host names, and a landing holds it across its staging, its gates, its publish and its scratch
 * drop. The claim in `integration_batches` only serializes one target; two targets of one host stage, gate and push
 * against the same disk, the same agent CLI logins and the same check commands.
 *
 * These drive real `flock` children from two kernels with their own scratch homes (their own queue database and their
 * own repository), so the contention is between two operating-system processes and not between two fibers. The
 * staging fixture exits 1 whenever another lander is inside the gate, which is the overlap the lock exists to prevent.
 */

/** A check that refuses to share the gate: it fails if another lander is already inside, then holds it for `hold`. */
const exclusiveStage = (gate: string, hold: string): CheckDefinition => ({
  id: 'stage',
  command: '/bin/sh',
  args: [
    '-c',
    `if test -e "$1/inside"; then echo "another lander was inside the gate"; exit 1; fi; mkdir -p "$1"; : > "$1/inside"; ${hold}; rm -f "$1/inside"`,
    'stage',
    gate,
  ],
})

/**
 * A check that holds the gate until the test writes `a-release`, and reports a violation the moment another lander
 * stages underneath it. Its own exit is a red either way: the entry refuses, so the lock has to free on a red too.
 */
const holdingStage = (gate: string): CheckDefinition => ({
  id: 'stage',
  command: '/bin/sh',
  args: [
    '-c',
    [
      'mkdir -p "$1"',
      ': > "$1/a-inside"',
      'i=0',
      'while test "$i" -lt 250; do',
      '  if test -e "$1/b-staged"; then echo "another lander staged while the path was held"; exit 1; fi',
      '  test -e "$1/a-release" && exit 1',
      '  sleep 0.02',
      '  i=$((i + 1))',
      'done',
      'exit 1',
    ].join('\n'),
    'stage',
    gate,
  ],
})

/** A check that marks the gate and passes: the waiter's stage, which must not run while the path is held. */
const markingStage = (gate: string): CheckDefinition => ({
  id: 'stage',
  command: '/bin/sh',
  args: ['-c', 'mkdir -p "$1"; : > "$1/b-staged"', 'stage', gate],
})

/** One installation: its own queue database, its own project repository, its own thread. */
const installation = (input: { readonly lockPath: string; readonly checks: ReadonlyArray<CheckDefinition>; readonly unit: string }) =>
  Effect.gen(function* () {
    const { root } = yield* initRepo
    const filename = yield* database
    const options: IntegrationQueueOptions = { batchSize: 1, hostLockPath: input.lockPath }
    const kernel = yield* boot({ filename, declared: input.checks, ...options })
    const thread = yield* preparedThread(kernel, {
      root,
      title: input.unit,
      file: `${input.unit}.txt`,
      content: `${input.unit}\n`,
      message: `adds ${input.unit}.txt`,
    })

    return { kernel, thread, filename }
  })

const enqueue = (kernel: KernelShape, thread: { readonly id: string }) =>
  kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))

/** Waits until `path` exists: a signal from a check. Dies at the bound, naming what it waited for. */
const untilFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const seen = yield* Effect.repeat(fs.exists(path).pipe(Effect.orElseSucceed(() => false)), {
      schedule: Schedule.spaced('10 millis'),
      until: exists => exists,
      times: 500,
    })
    if (!seen) return yield* Effect.die(new Error(`${path} never appeared`))
  })

/** The one entry a single-entry queue holds, once it settled. */
const onlyEntry = (entries: ReadonlyMap<string, IntegrationEntry>) => [...entries.values()][0]

/** Waits until the queue reports an entry in `status`: the claim happens before the run takes the host lock. */
const awaitStatus = (kernel: KernelShape, status: IntegrationEntry['status']) =>
  kernel.stream(integrationsWatch, {}).pipe(
    Stream.takeUntil(entry => entry.status === status),
    Stream.runDrain,
  )

describe('integration queue (host lock)', () => {
  it.live(
    'two installations on one host never stage at the same time, and the lock file outlives both',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const shared = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-lock-' })
        const lockPath = path.join(shared, 'host.lock')
        const gate = path.join(shared, 'gate')
        const first = yield* installation({ lockPath, checks: [exclusiveStage(gate, 'sleep 2')], unit: 'one' })
        const second = yield* installation({ lockPath, checks: [exclusiveStage(gate, 'sleep 2')], unit: 'two' })

        const watched = yield* Effect.all([collect(first.kernel, 1), collect(second.kernel, 1)])
        yield* Effect.all([enqueue(first.kernel, first.thread), enqueue(second.kernel, second.thread)], { concurrency: 2 })
        const [one, two] = yield* Effect.all([Fiber.join(watched[0]), Fiber.join(watched[1])])

        assert.strictEqual(onlyEntry(one.latest)?.status, 'landed', onlyEntry(one.latest)?.note ?? undefined)
        assert.strictEqual(onlyEntry(two.latest)?.status, 'landed', onlyEntry(two.latest)?.note ?? undefined)
        assert.isTrue(yield* fs.exists(lockPath), 'the lock file is never unlinked: the next lander opens the same path')
      }).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'a lander that dies mid-stage frees the path for the one waiting on it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const shared = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-lock-' })
        const lockPath = path.join(shared, 'host.lock')
        const gate = path.join(shared, 'gate')
        const holder = yield* installation({ lockPath, checks: [holdingStage(gate)], unit: 'holder' })
        const waiter = yield* installation({ lockPath, checks: [markingStage(gate)], unit: 'waiter' })

        const held = yield* collect(holder.kernel, 1)
        yield* enqueue(holder.kernel, holder.thread)
        // The holder is inside its stage, so it holds the path: the waiter's flock blocks on it from here.
        yield* untilFile(path.join(gate, 'a-inside'))

        const waited = yield* collect(waiter.kernel, 1)
        yield* enqueue(waiter.kernel, waiter.thread)
        yield* awaitStatus(waiter.kernel, 'running')
        assert.isFalse(yield* fs.exists(path.join(gate, 'b-staged')), 'the waiter stages nothing while the path is held')

        // The holder dies where it stands (its check goes red), so its scope closes and the path frees.
        yield* fs.writeFileString(path.join(gate, 'a-release'), 'go\n')
        const [holderOutcome, waiterOutcome] = yield* Effect.all([Fiber.join(held), Fiber.join(waited)])

        const heldEntry = onlyEntry(holderOutcome.latest)
        assert.strictEqual(heldEntry?.status, 'refused', heldEntry?.note ?? undefined)
        assert.notInclude(heldEntry?.note ?? '', 'another lander staged', 'the waiter never staged underneath the holder')
        const landed = onlyEntry(waiterOutcome.latest)
        assert.strictEqual(landed?.status, 'landed', landed?.note ?? undefined)
        assert.isTrue(yield* fs.exists(lockPath), 'the path is still there for the next lander')
      }).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'fails closed with a hint when the configured path cannot be taken',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const shared = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-lock-' })
        // The parent the operator never created: flock cannot open it, and nothing may be staged or landed instead.
        const lockPath = path.join(shared, 'missing', 'host.lock')
        const installation_ = yield* installation({ lockPath, checks: [], unit: 'blocked' })

        const watched = yield* collect(installation_.kernel, 1)
        yield* enqueue(installation_.kernel, installation_.thread)
        const outcome = yield* Fiber.join(watched)

        const entry = onlyEntry(outcome.latest)
        assert.strictEqual(entry?.status, 'refused', entry?.note ?? undefined)
        assert.include(entry?.note ?? '', 'integration-queue.hostLockPath', 'the recovery names the setting to fix')
        assert.include(entry?.note ?? '', 'flock', 'the recovery names the command that has to work')
      }).pipe(Effect.provide(platform)),
    120_000,
  )
})
