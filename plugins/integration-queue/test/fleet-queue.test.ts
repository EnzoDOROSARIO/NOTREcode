import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { contribute, definePlugin, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { toolsExposed } from '@maocode/mcp/contracts'
import { runsPlugin } from '@maocode/runs'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { landingDrop, landingEnqueue, landingHistory, landingQueue, landingReorder } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'

/**
 * The fleet's landing queue, read from the two files the lead's scripts own (`land-queue.txt` and `landq/ledger.tsv`).
 * These fixtures stand in for the live queue: no test here ever reads or writes `/Users/astahmer/dev/maocode-threads`,
 * and every write runs in a temp folder copied from them.
 */

const alice = human('alice', { correlationId: 'test' })

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

type FleetPaths = { readonly queue: string; readonly ledger: string }

interface FleetHarness {
  readonly kernel: KernelShape
  /** The temp folder the two files were copied into: the only queue a test may touch. */
  readonly fleet: FleetPaths
}

/** A private copy of the fixtures. */
const copyFixtures = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-landing-fleet-files-' })
  const fixtures = path.resolve(yield* path.fromFileUrl(new URL('.', import.meta.url)), 'fixtures/fleet')
  const fleet: FleetPaths = { queue: path.join(directory, 'land-queue.txt'), ledger: path.join(directory, 'ledger.tsv') }
  yield* fs.copy(path.join(fixtures, 'land-queue.txt'), fleet.queue)
  yield* fs.copy(path.join(fixtures, 'ledger.tsv'), fleet.ledger)
  return fleet
})

/** The queue plugin on a temp SQLite file with the layout and the runs engine, pointed at a copy of the fixtures. */
const withQueue = <A, E>(
  body: (context: FleetHarness) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  options: { readonly fleet?: FleetPaths | false } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-landing-fleet-' })
    const fleet = yield* copyFixtures
    // `fleet: false` is the unconfigured kernel; anything else, the copied fixtures unless the case names its own.
    const configured = options.fleet === false ? null : (options.fleet ?? fleet)
    const pluginOptions = configured === null ? { paused: true } : { paused: true, fleet: configured }
    const kernel = yield* makeKernel([exposureBase, layoutPlugin(), runsPlugin(), integrationQueuePlugin(pluginOptions)]).pipe(
      Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'integrations.db') })),
    )
    return yield* body({ kernel, fleet: configured ?? fleet })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('landing.queue', () => {
  it.live(
    'the queue file in order, each line with its last verdict from the ledger',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const entries = yield* kernel.invoke(landingQueue, {}).pipe(withInvocation(alice))
          assert.deepStrictEqual(
            entries.map(entry => [entry.position, entry.id, entry.bookmark, entry.status]),
            [
              [1, 'aa11bb22cc33', 'l-r120-alpha', 'refused'],
              [2, 'bb22cc33dd44', 'l-r120-beta', 'queued'],
              [3, 'cc33dd44ee55', 'l-r120-gamma', 'running'],
            ],
          )
          // The refusal detail is the last verdict's own text, with the trailing space the ledger carries cut.
          assert.strictEqual(entries[0]?.detail, 'CONFLICTS VISION.md plugins/agent-loop/src/turn.ts')
          assert.isNull(entries[0]?.lane)
          // A requeued line is queued again: its last event and its time, not the refusal before it.
          assert.strictEqual(entries[1]?.since, '2026-12-08 20:30:00')
          assert.strictEqual(entries[1]?.detail, 'by=land-line')
          // A running line names the lane and the lander its event was written on.
          assert.strictEqual(entries[2]?.lane, 2)
          assert.strictEqual(entries[2]?.lander, 'cachyos-x8664-alex')
          assert.isTrue(fleet.queue.endsWith('land-queue.txt'))
        }),
      ),
    20_000,
  )

  it.live(
    'a queue line the ledger never saw is queued with no verdict, and a malformed ledger row is skipped instead of failing the read',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* fs.writeFileString(fleet.queue, 'dd44ee55ff66 l-r120-delta\neeff00112233 l-r120-never-seen\n')
          const entries = yield* kernel.invoke(landingQueue, {}).pipe(withInvocation(alice))
          assert.deepStrictEqual(
            entries.map(entry => [entry.bookmark, entry.status]),
            [
              ['l-r120-delta', 'pushed'],
              ['l-r120-never-seen', 'queued'],
            ],
          )
          assert.match(entries[0]?.detail ?? '', /gate 3m00s/u)
          assert.isNull(entries[1]?.since)
        }),
      ),
    20_000,
  )

  it.live(
    'off by default: without the two paths it refuses and names the settings that turn it on, never an empty queue',
    () =>
      withQueue(
        ({ kernel }) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(kernel.invoke(landingQueue, {}).pipe(withInvocation(alice)))
            assert.strictEqual(error._tag, 'LandingQueueUnavailable')
            assert.include(error.hint, 'integration-queue.fleet.queue')
            assert.include(error.hint, 'integration-queue.fleet.ledger')
          }),
        { fleet: false },
      ),
    20_000,
  )
})

describe('landing.history', () => {
  it.live(
    'settled verdicts newest first with the gate time, the first red, the lane and the lander',
    () =>
      withQueue(({ kernel }) =>
        Effect.gen(function* () {
          const history = yield* kernel.invoke(landingHistory, {}).pipe(withInvocation(alice))
          assert.strictEqual(history.total, 4)
          assert.deepStrictEqual(
            history.rows.map(row => [row.bookmark, row.verdict]),
            [
              ['l-r120-epsilon', 'cancelled'],
              ['l-r120-beta', 'refused'],
              ['l-r120-alpha', 'refused'],
              ['l-r120-delta', 'pushed'],
            ],
          )
          const pushed = history.rows[3]
          assert.strictEqual(pushed?.gateSeconds, 180)
          assert.strictEqual(pushed?.gateText, '3m00s')
          assert.strictEqual(pushed?.lane, 1)
          assert.strictEqual(pushed?.lander, 'm1-perso')
          const refused = history.rows[1]
          assert.strictEqual(refused?.firstRed, 'plugins/workstream/test/board.test.ts > Work board > rows carry their queue place')
          assert.isNull(refused?.gateSeconds)
          assert.isNull(refused?.gateText)
          assert.isNull(history.rows[2]?.firstRed)
          assert.strictEqual(history.rows[2]?.detail, 'CONFLICTS VISION.md plugins/agent-loop/src/turn.ts')
        }),
      ),
    20_000,
  )
})

describe('landing writes', () => {
  it.live(
    'reorder moves a queued line before another without touching the ledger, and drop removes only the line it names',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const ledgerBefore = yield* fs.readFileString(fleet.ledger)
          const reordered = yield* kernel.invoke(landingReorder, { bookmark: 'l-r120-gamma', before: 'l-r120-alpha' }).pipe(withInvocation(alice))
          assert.deepStrictEqual(
            reordered.map(entry => entry.bookmark),
            ['l-r120-gamma', 'l-r120-alpha', 'l-r120-beta'],
          )
          const dropped = yield* kernel.invoke(landingDrop, { bookmark: 'l-r120-alpha' }).pipe(withInvocation(alice))
          assert.deepStrictEqual(
            dropped.map(entry => entry.bookmark),
            ['l-r120-gamma', 'l-r120-beta'],
          )
          assert.strictEqual(yield* fs.readFileString(fleet.queue), 'cc33dd44ee55 l-r120-gamma\nbb22cc33dd44 l-r120-beta\n')
          assert.strictEqual(yield* fs.readFileString(fleet.ledger), ledgerBefore)
          assert.isTrue(fleet.queue.startsWith(path.sep))
        }),
      ),
    20_000,
  )

  it.live(
    'a lock another process holds refuses with the way out, and the queue file is left exactly as it was',
    () =>
      withQueue(({ kernel, fleet }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const before = yield* fs.readFileString(fleet.queue)
          yield* fs.makeDirectory(path.join(path.dirname(fleet.queue), '.qadd.lock'))
          const error = yield* Effect.flip(kernel.invoke(landingDrop, { bookmark: 'l-r120-alpha' }).pipe(withInvocation(alice)))
          assert.strictEqual(error._tag, 'LandingQueueBusy')
          assert.include(error.hint, 'qadd')
          assert.strictEqual(yield* fs.readFileString(fleet.queue), before)
        }),
      ),
    20_000,
  )

  it.live(
    'a bookmark the queue does not hold is refused, so a drop never rewrites the file for nothing',
    () =>
      withQueue(({ kernel }) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(kernel.invoke(landingDrop, { bookmark: 'l-r120-nope' }).pipe(withInvocation(alice)))
          assert.strictEqual(error._tag, 'LandingNotFound')
          assert.include(error.hint, 'mao landing queue')
        }),
      ),
    20_000,
  )

  it.live(
    'enqueue hands the id, the bookmark and the two paths to the configured qadd script, then answers the queue it read back',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-landing-fleet-' })
        const allowed = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-landing-fleet-allowed-' })
        const fleet = yield* copyFixtures
        // A stand-in for the lead's qadd: the adapter contract is the argv, the two env paths, and the queue it leaves.
        const script = path.join(directory, 'qadd-fake.sh')
        yield* fs.writeFileString(
          script,
          [
            '#!/usr/bin/env bash',
            'set -eu',
            'test "$QADD_QUEUE" = "' + fleet.queue + '" || exit 9',
            'test "$QADD_JJ_REPO" = "' + allowed + '" || exit 9',
            'printf "%s %s\\n" "$1" "$2" >> "$QADD_QUEUE"',
            'echo "QUEUED $1 $2"',
            '',
          ].join('\n'),
        )
        const kernel = yield* makeKernel([
          exposureBase,
          layoutPlugin(),
          runsPlugin(),
          integrationQueuePlugin({
            paused: true,
            fleet: { queue: fleet.queue, ledger: fleet.ledger, qadd: script, repo: allowed },
          }),
        ]).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'integrations.db') })))
        const entries = yield* kernel.invoke(landingEnqueue, { id: 'ff00ff00ff00', bookmark: 'l-r121-new' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          entries.map(entry => entry.bookmark),
          ['l-r120-alpha', 'l-r120-beta', 'l-r120-gamma', 'l-r121-new'],
        )
        assert.include(yield* fs.readFileString(fleet.queue), 'ff00ff00ff00 l-r121-new')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    25_000,
  )
})
