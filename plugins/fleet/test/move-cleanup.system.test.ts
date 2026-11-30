import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Clock, Effect, FileSystem, Path } from 'effect'
import { makeMoveCleanup } from '../src/move-cleanup.ts'

/**
 * What one worker leave behind when it stops mid-work is reaped by the next epoch, against a real filesystem and real
 * pids: the claim is that a rejoin removes the old epoch's process, roots, spool and handles, keeps a neighbouring
 * process and folder it never recorded, keeps the pinned checkpoint, refuses a pid the operating system handed to
 * another program, and reports an unreachable source as pending instead of green.
 */

const sleeper = 'setInterval(() => {}, 1000)\n'

const fixture = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectory({ prefix: 'maocode-move-cleanup-' })
    const home = path.join(dir, 'home')
    yield* fs.makeDirectory(home, { recursive: true })
    const script = path.join(dir, 'sleeper.mjs')
    yield* fs.writeFileString(script, sleeper)
    return { dir, home, script, fs, path }
  })

/** A directory inside this worker's home, holding one file so a delete has something to remove. */
const directory = (fs: FileSystem.FileSystem, path: Path.Path, home: string, relative: string) =>
  Effect.gen(function* () {
    const root = path.join(home, relative)
    yield* fs.makeDirectory(root, { recursive: true })
    yield* fs.writeFileString(path.join(root, 'payload.txt'), relative)
    return root
  })

/** A handle file: a route, a port, a reservation or a wake reference is one small file this worker wrote. */
const handle = (fs: FileSystem.FileSystem, path: Path.Path, home: string, relative: string) =>
  Effect.gen(function* () {
    const file = path.join(home, relative)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, `${relative}\n`)
    return file
  })

/** A detached child, the way a turn that outlived its daemon runs here: its pid leads its own process group. */
const detached = (script: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, [script], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }),
    )
    return Number(handle.pid)
  })

const alive = (pid: number) => Effect.flatMap(Host, host => host.isAlive(pid))

/** Waits until the operating system no longer lists the pid, or the budget runs out: no fixed sleep. */
const waitDead = (pid: number) =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + 5_000
    const loop = (): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!(yield* alive(pid))) return
        if ((yield* Clock.currentTimeMillis) >= deadline) return
        yield* Effect.sleep('25 millis')
        return yield* loop()
      })
    return yield* loop()
  })

const stop = (pid: number) =>
  Effect.sync(() => {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  })

describe('move cleanup', () => {
  it.live(
    'a rejoin reaps what the old epoch left, keeps the neighbour and the pinned checkpoint, and leaves no wake reference',
    () =>
      Effect.gen(function* () {
        const { dir, home, script, fs, path } = yield* fixture()
        const oldProcess = yield* detached(script)
        const neighbour = yield* detached(script)
        const outsider = yield* directory(fs, path, home, 'neighbour')
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const first = yield* makeMoveCleanup({ fs, path, homeDirectory: home, worker: 'worker-1' })
            const root = yield* directory(fs, path, home, 'runs/snapshot-a')
            const spool = yield* directory(fs, path, home, 'spool/move-7')
            const route = yield* handle(fs, path, home, 'handles/route-7')
            const port = yield* handle(fs, path, home, 'handles/port-7')
            const reservation = yield* handle(fs, path, home, 'handles/reservation-7')
            const wake = yield* handle(fs, path, home, 'handles/wake-7')
            const checkpoint = yield* directory(fs, path, home, 'checkpoint/latest')
            yield* first.acquire({ kind: 'process', key: 'turn/1', title: 'a turn running here', pid: oldProcess, command: script })
            yield* first.acquire({ kind: 'root', key: 'runs/snapshot-a', title: 'a materialized snapshot', path: root })
            yield* first.acquire({ kind: 'spool', key: 'move-7', title: 'a move spool', path: spool })
            yield* first.acquire({ kind: 'route', key: 'route-7', title: 'a portal route for a moved turn', path: route })
            yield* first.acquire({ kind: 'port', key: 'port-7', title: 'a port a scratch process listened on', path: port })
            yield* first.acquire({ kind: 'reservation', key: 'reservation-7', title: 'a target reservation', path: reservation })
            yield* first.acquire({ kind: 'wake', key: 'wake-7', title: 'a keep-awake reference held for a turn', path: wake })
            yield* first.acquire({ kind: 'root', key: 'checkpoint/latest', title: 'the last verified checkpoint', path: checkpoint })

            // The daemon died here; the machine comes back and the worker rejoins under a fresh epoch.
            const rejoined = yield* makeMoveCleanup({ fs, path, homeDirectory: home, worker: 'worker-1' })
            assert.notStrictEqual(rejoined.epoch, first.epoch, 'a rejoin opens a fresh epoch over the same ledger')
            assert.strictEqual((yield* rejoined.entries).length, 8, 'the ledger survived the daemon')
            const report = yield* rejoined.reconcile({ source: { worker: 'worker-1', reachable: true } })

            assert.strictEqual(report.state, 'drained')
            assert.deepStrictEqual(
              report.receipts.map(receipt => [receipt.id, receipt.state]),
              [
                ['process:turn/1', 'reaped'],
                ['root:runs/snapshot-a', 'reaped'],
                ['spool:move-7', 'reaped'],
                ['route:route-7', 'reaped'],
                ['port:port-7', 'reaped'],
                ['reservation:reservation-7', 'reaped'],
                ['wake:wake-7', 'reaped'],
                ['root:checkpoint/latest', 'kept'],
              ],
            )
            yield* waitDead(oldProcess)
            assert.isFalse(yield* alive(oldProcess), 'the old epoch’s process is gone')
            assert.isTrue(yield* alive(neighbour), 'the neighbouring process this worker never recorded still runs')
            for (const gone of [root, spool, route, port, reservation, wake]) assert.isFalse(yield* fs.exists(gone), `${gone} is gone`)
            assert.isTrue(yield* fs.exists(outsider), 'the neighbouring folder is untouched')
            assert.isTrue(yield* fs.exists(checkpoint), 'the last verified checkpoint is retained, not reaped')
            assert.deepStrictEqual(
              (yield* rejoined.entries).map(entry => entry.id),
              ['root:checkpoint/latest'],
              'only the pinned checkpoint is still owned',
            )
            assert.isFalse(
              (yield* rejoined.entries).some(entry => entry.kind === 'wake'),
              'no wake reference is left after the final cleanup',
            )

            // A second pass over the same home is idempotent: nothing left to do, nothing new to report as green.
            const again = yield* rejoined.reconcile()
            assert.strictEqual(again.state, 'drained')
            assert.deepStrictEqual(
              again.receipts.map(receipt => [receipt.id, receipt.state]),
              [['root:checkpoint/latest', 'kept']],
            )
            assert.isTrue(yield* fs.exists(checkpoint))
          }),
          Effect.gen(function* () {
            yield* stop(oldProcess)
            yield* stop(neighbour)
            yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // Two real children, a real `ps` and a real ledger: 2–8 s on a loaded machine.
    20_000,
  )

  it.live(
    'refuses a pid the operating system handed to another program, and keeps the record it cannot prove',
    () =>
      Effect.gen(function* () {
        const { dir, home, script, fs, path } = yield* fixture()
        const neighbour = yield* detached(script)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const cleanup = yield* makeMoveCleanup({ fs, path, homeDirectory: home, worker: 'worker-1' })
            yield* cleanup.acquire({
              kind: 'process',
              key: 'turn/2',
              title: 'a turn that was running',
              pid: neighbour,
              command: 'next dev --port 3000',
              epoch: 'worker-1:0',
            })
            const report = yield* cleanup.reconcile()
            assert.strictEqual(report.state, 'blocked')
            assert.deepStrictEqual(
              report.receipts.map(receipt => [receipt.id, receipt.state]),
              [['process:turn/2', 'refused']],
            )
            assert.include(report.receipts[0]?.message ?? '', 'the pid was reused')
            assert.isTrue(yield* alive(neighbour), 'nothing was signalled')
            assert.deepStrictEqual(
              (yield* cleanup.entries).map(entry => entry.id),
              ['process:turn/2'],
              'a record it could not prove stays in the ledger',
            )
          }),
          Effect.gen(function* () {
            yield* stop(neighbour)
            yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'reports a source that did not acknowledge as pending, reaps nothing of it, and drains once it does',
    () =>
      Effect.gen(function* () {
        const { dir, home, fs, path } = yield* fixture()
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const cleanup = yield* makeMoveCleanup({ fs, path, homeDirectory: home, worker: 'worker-1' })
            const spool = yield* directory(fs, path, home, 'spool/move-8')
            const route = yield* handle(fs, path, home, 'handles/route-8')
            // A move whose source is another worker: this machine holds its spool and route until it proves the source
            // stopped writing.
            const fromSource = { worker: 'worker-2', epoch: 'worker-2:3' }
            yield* cleanup.acquire({ kind: 'spool', key: 'move-8', title: 'a move spool', path: spool, ...fromSource })
            yield* cleanup.acquire({ kind: 'route', key: 'route-8', title: 'a portal route', path: route, ...fromSource })

            const fenced = yield* cleanup.reconcile({ source: { worker: 'worker-2', reachable: false } })
            assert.strictEqual(fenced.state, 'pending', 'an unreachable source is fenced, never verified clean')
            assert.deepStrictEqual(
              fenced.receipts.map(receipt => [receipt.id, receipt.state]),
              [
                ['spool:move-8', 'pending'],
                ['route:route-8', 'pending'],
              ],
            )
            assert.include(fenced.receipts[0]?.message ?? '', 'worker-2')
            assert.isTrue(yield* fs.exists(spool), 'nothing of an unacknowledged source is reaped')
            assert.isTrue(yield* fs.exists(route))
            assert.strictEqual((yield* cleanup.entries).length, 2)

            const acknowledged = yield* cleanup.reconcile({ source: { worker: 'worker-2', reachable: true } })
            assert.strictEqual(acknowledged.state, 'drained')
            assert.isFalse(yield* fs.exists(spool))
            assert.isFalse(yield* fs.exists(route))
            assert.deepStrictEqual(yield* cleanup.entries, [])
          }),
          fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'never reports drained while a bounded pass left visits for the next one',
    () =>
      Effect.gen(function* () {
        const { dir, home, fs, path } = yield* fixture()
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const cleanup = yield* makeMoveCleanup({ fs, path, homeDirectory: home, worker: 'worker-1' })
            const spools = yield* Effect.forEach(['a', 'b', 'c'], name =>
              Effect.flatMap(directory(fs, path, home, `spool/${name}`), root =>
                Effect.as(cleanup.acquire({ kind: 'spool', key: name, title: `spool ${name}`, path: root, epoch: 'worker-1:0' }), root),
              ),
            )
            const bounded = yield* cleanup.reconcile({ limit: 2 })
            assert.strictEqual(bounded.receipts.filter(receipt => receipt.state === 'reaped').length, 2)
            assert.strictEqual(bounded.state, 'pending', 'a pass that left visits is not green')
            assert.strictEqual((yield* cleanup.entries).length, 1)
            assert.strictEqual((yield* cleanup.reconcile()).state, 'drained')
            assert.deepStrictEqual(yield* cleanup.entries, [])
            for (const gone of spools) assert.isFalse(yield* fs.exists(gone))
          }),
          fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
