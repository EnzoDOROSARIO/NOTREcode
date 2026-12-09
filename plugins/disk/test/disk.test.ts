import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel, withInvocation, type KernelShape } from '@maocode/kernel'
import { agent, human } from '@maocode/kernel-test/invocation'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { diskHeadroom, diskPreview, diskReclaim, diskScan, diskUsage } from '../src/contracts.ts'
import { makeDiskPlugin } from '../src/plugin.ts'

const gib = 1024 ** 3

const workspacesList = defineOperation({
  id: 'workspaces.list',
  kind: 'query',
  description: 'test: the recorded thread workspaces',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ thread: Schema.String, path: Schema.String, project: Schema.String })),
})
const threadsList = defineOperation({
  id: 'threads.list',
  kind: 'query',
  description: 'test: thread titles',
  input: Schema.Struct({ includeArchived: Schema.optionalKey(Schema.Boolean), limit: Schema.optionalKey(Schema.Number) }),
  output: Schema.Json,
})
const processesList = defineOperation({
  id: 'processes.list',
  kind: 'query',
  description: 'test: supervised processes',
  input: Schema.Struct({}),
  output: Schema.Json,
})
const hostMetrics = defineOperation({
  id: 'host.metrics',
  kind: 'query',
  description: 'test: the volume',
  input: Schema.Struct({}),
  output: Schema.Json,
})
const workspacesRemove = defineOperation({
  id: 'workspaces.remove',
  kind: 'mutation',
  description: 'test: removes one workspace and records it',
  input: Schema.Struct({ thread: Schema.String, confirm: Schema.Literal(true) }),
  output: Schema.Json,
})

interface Fixtures {
  readonly workspaces: ReadonlyArray<{ thread: string; path: string; project: string }>
  readonly processes: ReadonlyArray<{ name: string; cwd: string; status: string }>
  readonly removed: Array<string>
}

const standIns = (fixtures: Fixtures) =>
  definePlugin({
    id: 'disk-test-stand-ins',
    version: '1.0.0',
    operations: [workspacesList, threadsList, processesList, hostMetrics, workspacesRemove],
    setup: Effect.succeed([
      contribute(workspacesList).impl({ name: 'rows', strength: 'default', run: () => Effect.succeed([...fixtures.workspaces]) }),
      contribute(threadsList).impl({
        name: 'titles',
        strength: 'default',
        run: () =>
          Effect.succeed({
            threads: fixtures.workspaces.map(row => ({ id: row.thread, title: row.thread === 't1' ? 'Fix the disk' : 'Ship the panel' })),
            next: null,
          }),
      }),
      contribute(processesList).impl({ name: 'rows', strength: 'default', run: () => Effect.succeed(fixtures.processes) }),
      contribute(hostMetrics).impl({
        name: 'volume',
        strength: 'default',
        run: () => Effect.succeed({ disk: { path: '/volume', totalBytes: 460 * gib, availableBytes: 40 * gib } }),
      }),
      contribute(workspacesRemove).impl({
        name: 'rows',
        strength: 'default',
        run: input =>
          Effect.sync(() => {
            fixtures.removed.push(input.thread)
            return { removed: true }
          }),
      }),
    ]),
  })

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'disk.db')
})

const makeTree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const base = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-disk-usage-' })
  const one = path.join(base, 'one')
  const two = path.join(base, 'two')
  yield* fs.makeDirectory(path.join(one, 'src'), { recursive: true })
  yield* fs.makeDirectory(path.join(one, 'node_modules', 'pkg'), { recursive: true })
  yield* fs.makeDirectory(path.join(two, 'dist'), { recursive: true })
  yield* fs.writeFileString(path.join(one, 'src', 'main.ts'), 'x'.repeat(64))
  yield* fs.writeFileString(path.join(one, 'node_modules', 'pkg', 'index.js'), 'y'.repeat(256))
  yield* fs.writeFileString(path.join(two, 'dist', 'app.js'), 'z'.repeat(128))
  return { fs, path, base, one, two }
})

/** The first read runs the walk inline in these tests (`inlineScan`), so it answers with the snapshot already. */
const firstUsage = (kernel: KernelShape) => kernel.invoke(diskUsage, {})

describe('the disk plugin', () => {
  it.live('attributes a workspace to its thread, breaks it down by role and keeps the volume', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const tree = yield* makeTree
      yield* Effect.gen(function* () {
        const fixtures: Fixtures = { workspaces: [{ thread: 't1', path: tree.one, project: '/project' }], processes: [], removed: [] }
        const kernel = yield* makeKernel([standIns(fixtures), makeDiskPlugin({ liveWriteMs: 0, staleAfterMs: 60 * 60_000, scan: true, includeCaches: false, inlineScan: true })])
        const usage = yield* firstUsage(kernel)
        assert.notStrictEqual(usage.scan.at, null, 'the inline walk has a snapshot by the first read')
        assert.strictEqual(usage.threads.length, 1)
        const row = usage.threads[0]
        assert.isDefined(row)
        assert.strictEqual(row.thread, 't1')
        assert.strictEqual(row.title, 'Fix the disk')
        assert.isAtLeast(row.sizeBytes, 4096)
        assert.isAtLeast(row.roles.dependencies, 4096, 'node_modules is a dependency tree')
        assert.isAtLeast(row.roles.checkout, 4096)
        assert.strictEqual(row.state, 'stale')
        assert.strictEqual(usage.volume.floorBytes, Math.max(15 * gib, Math.round((460 * gib * 5) / 100)))
        assert.strictEqual(usage.scan.state, 'done')
        assert.isAtLeast(usage.scan.files, 2)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('previews what frees, skips a workspace a process is using, and refusals change nothing', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const tree = yield* makeTree
      yield* Effect.gen(function* () {
        const fixtures: Fixtures = {
          workspaces: [
            { thread: 't1', path: tree.one, project: '/project' },
            { thread: 't2', path: tree.two, project: '/project' },
          ],
          processes: [{ name: 'vite', cwd: tree.two, status: 'running' }],
          removed: [],
        }
        const kernel = yield* makeKernel([standIns(fixtures), makeDiskPlugin({ liveWriteMs: 0, staleAfterMs: 60 * 60_000, scan: true, includeCaches: false, inlineScan: true })])
        yield* firstUsage(kernel)
        const ok = yield* kernel.invoke(diskPreview, { kind: 'thread-workspace', ids: ['t1'] })
        assert.strictEqual(ok.items.length, 1)
        assert.strictEqual(ok.skipped.length, 0)
        assert.isAtLeast(ok.expectedFreeBytes, 4096)
        assert.isTrue(ok.permanent)
        const blocked = yield* kernel.invoke(diskPreview, { kind: 'thread-workspace', ids: ['t2'] })
        assert.strictEqual(blocked.items.length, 0)
        assert.strictEqual(blocked.skipped[0]?.reason, 'running')
        assert.strictEqual(blocked.skipped[0]?.action, 'reclaim once that turn ends')
        const wrongBytes = yield* Effect.flip(
          kernel.invoke(diskReclaim, { kind: 'thread-workspace', ids: ['t1'], expectedFreeBytes: ok.expectedFreeBytes + 1, confirm: true }),
        )
        if (wrongBytes._tag !== 'DiskReclaimRefused') assert.fail(`expected a refusal, got ${wrongBytes._tag}`)
        assert.strictEqual(fixtures.removed.length, 0, 'a refusal changes nothing')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('reclaims through workspaces.remove only for a person, and records what it promised', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const tree = yield* makeTree
      yield* Effect.gen(function* () {
        const fixtures: Fixtures = { workspaces: [{ thread: 't1', path: tree.one, project: '/project' }], processes: [], removed: [] }
        const kernel = yield* makeKernel([standIns(fixtures), makeDiskPlugin({ liveWriteMs: 0, staleAfterMs: 60 * 60_000, scan: true, includeCaches: false, inlineScan: true })])
        yield* firstUsage(kernel)
        const receipt = yield* kernel.invoke(diskPreview, { kind: 'thread-workspace', ids: ['t1'] })
        const asAgent = yield* Effect.flip(
          kernel
            .invoke(diskReclaim, { kind: 'thread-workspace', ids: ['t1'], expectedFreeBytes: receipt.expectedFreeBytes, confirm: true })
            .pipe(withInvocation(agent('coder', { correlationId: 'test-disk-agent' }))),
        )
        if (asAgent._tag !== 'DiskReclaimRefused') assert.fail(`expected a refusal, got ${asAgent._tag}`)
        assert.strictEqual(asAgent.reason, 'not-a-person')
        assert.strictEqual(fixtures.removed.length, 0)
        const result = yield* kernel
          .invoke(diskReclaim, { kind: 'thread-workspace', ids: ['t1'], expectedFreeBytes: receipt.expectedFreeBytes, confirm: true })
          .pipe(withInvocation(human('alice', { correlationId: 'test-disk-reclaim' })))
        assert.deepStrictEqual(fixtures.removed, ['t1'])
        assert.strictEqual(result.removed.length, 1)
        assert.strictEqual(result.promisedBytes, receipt.expectedFreeBytes)
        assert.isAtLeast(result.freedBytes, 0)
        const after = yield* kernel.invoke(diskUsage, {})
        assert.strictEqual(after.ledger.length, 1)
        assert.strictEqual(after.ledger[0]?.items, 1)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('answers the pre-flight headroom and scans on demand', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const tree = yield* makeTree
      yield* Effect.gen(function* () {
        const fixtures: Fixtures = { workspaces: [{ thread: 't1', path: tree.one, project: '/project' }], processes: [], removed: [] }
        const kernel = yield* makeKernel([standIns(fixtures), makeDiskPlugin({ liveWriteMs: 0, staleAfterMs: 60 * 60_000, scan: true, includeCaches: false, inlineScan: true })])
        yield* firstUsage(kernel)
        const headroom = yield* kernel.invoke(diskHeadroom, { needBytes: 100 * gib })
        assert.isFalse(headroom.fits)
        assert.isAtLeast(headroom.reclaimableIdleBytes, 0)
        assert.match(headroom.suggestion ?? '', /Reclaim/u)
        const fits = yield* kernel.invoke(diskHeadroom, { needBytes: 1024 })
        assert.isTrue(fits.fits)
        const scan = yield* kernel.invoke(diskScan, {})
        assert.include(['queued', 'running', 'done', 'partial'], scan.state)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
