import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fsEdit, fsRead, fsWrite } from '../src/contracts.ts'
import { contentHash, makeReadLedger } from '../src/read-ledger.ts'
import { agentIn, workspace } from './harness.ts'

/**
 * The agent loop's injection seam, restated: this package loads below the loop, so a finalize contribution selects
 * `agent.context.inject` by id (`contributeEach`), and the loop's own contract
 * (`plugins/agent-loop/src/context-injection-contracts.ts`) is what a real generation registers. The shape is all this
 * plugin appends to: kind, key, text and source.
 */
const Injection = Schema.Struct({ kind: Schema.String, key: Schema.String, text: Schema.String, source: Schema.String })

const injectedContext = defineOperation({
  id: 'agent.context.inject',
  kind: 'query',
  description: 'The runtime context of one model step, as the loop collects it.',
  input: Schema.Struct({ threadId: Schema.String, agent: Schema.String, step: Schema.Int }),
  output: Schema.Array(Injection),
})

const collector = definePlugin({
  id: 'test-collector',
  version: '1.0.0',
  operations: [injectedContext],
  setup: Effect.succeed([contribute(injectedContext).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** What the loop's snapshot of this thread's next step carries. */
const snapshot = (kernel: KernelShape, root: string, thread: string) =>
  kernel.invoke(injectedContext, { threadId: thread, agent: 'default', step: 1 }).pipe(withInvocation(agentIn(thread, root)))

describe('the file-changed injection', () => {
  it.live('reports a file changed outside the agent edits, and stays quiet about the one it edited', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({
        tools: { fileChanged: { enabled: true } },
        files: { 'a.txt': 'alpha\n', 'dir/b.txt': 'beta\n' },
        plugins: [collector],
      })
      const as = withInvocation(agentIn('thread-a', root))
      yield* kernel.invoke(fsRead, { path: 'a.txt' }).pipe(as)
      yield* kernel.invoke(fsRead, { path: 'dir/b.txt' }).pipe(as)
      assert.deepStrictEqual(yield* snapshot(kernel, root, 'thread-a'), [], 'a file nobody touched is not a change')

      // The thread's own edit is not somebody else's change: the ledger records the write it made.
      yield* kernel.invoke(fsEdit, { path: 'dir/b.txt', edits: [{ old: 'beta', new: 'rewritten' }] }).pipe(as)
      // Someone else (an editor, a build, another agent) writes the other file: no agent tool call saw it happen.
      yield* fs.writeFileString(path.join(root, 'a.txt'), 'changed outside the agent\n')

      const entries = yield* snapshot(kernel, root, 'thread-a')
      assert.lengthOf(entries, 1, 'only the file the agent did not write itself is reported')
      const [changed] = entries
      assert.isDefined(changed)
      assert.strictEqual(changed.kind, 'file-changed')
      assert.strictEqual(changed.key, 'a.txt')
      assert.strictEqual(changed.source, '@notrecode/tools-core')
      assert.include(changed.text, 'changed since you read it at')
      assert.notInclude(changed.text, 'changed outside the agent', 'paths and times, never the contents')
      yield* fs.writeFileString(path.join(root, 'a.txt'), 'changed twice, outside\n')
      // A change is told by its write time: two writes inside one millisecond (a fast host) look like one, so the second
      // write is dated in the future, as a real later edit would be.
      const later = new Date('2100-01-01T00:00:00Z')
      yield* fs.utimes(path.join(root, 'a.txt'), later, later)
      const again = yield* snapshot(kernel, root, 'thread-a')
      assert.lengthOf(again, 1)
      assert.strictEqual(again[0]?.key, 'a.txt')
      assert.notStrictEqual(again[0]?.text, changed.text, 'a second change is a new thing to look at')
      assert.deepStrictEqual(yield* snapshot(kernel, root, 'thread-b'), [], 'receipts are per thread')
    }),
  )

  it.live('reports workspace-relative paths, at most ten of them, and a file that disappeared', () =>
    Effect.gen(function* () {
      const files = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`many/f${index}.txt`, `v${index}\n`]))
      const { kernel, fs, path, root } = yield* workspace({ tools: { fileChanged: { enabled: true } }, files, plugins: [collector] })
      const as = withInvocation(agentIn('thread-many', root))
      for (const file of Object.keys(files)) yield* kernel.invoke(fsRead, { path: file }).pipe(as)
      for (const file of Object.keys(files)) yield* fs.writeFileString(path.join(root, file), `${file}\n`)
      yield* fs.remove(path.join(root, 'many/f0.txt'))

      const entries = yield* snapshot(kernel, root, 'thread-many')
      const changed = entries.filter(entry => entry.key !== 'more')
      assert.lengthOf(changed, 10, 'a step carries ten changed paths at most')
      assert.isTrue(
        changed.every(entry => entry.key.startsWith('many/')),
        'relative to the workspace, never absolute',
      )
      const keys = changed.map(entry => entry.key)
      assert.deepStrictEqual(keys, keys.toSorted(), 'a stable order, so two steps render the same reminder')
      const more = entries.find(entry => entry.key === 'more')
      assert.isDefined(more)
      assert.include(more.text, '2 more files')
      const gone = changed.find(entry => entry.key === 'many/f0.txt')
      assert.isDefined(gone, 'a removed file is a change too')
      assert.include(gone.text, 'removed or moved')
    }),
  )

  /**
   * Two modules kept the same per-owner receipt map: the safety ledger, and the mirror `file-changed` wrapped around it
   * to remember a read time beside each version. Both wrote on every read and both wrote again on every write, and only
   * agreeing by convention kept a stale write refused. One map, in the ledger, is what both read now.
   */
  it.effect('keeps one owner receipt map, in the ledger, and no mirror of it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(yield* path.fromFileUrl(new URL('../src/', import.meta.url)))
      const files = yield* fs.glob('**/*.ts', { root })
      const sources = yield* Effect.forEach(files, file => Effect.map(fs.readFileString(path.join(root, file)), text => ({ file, text })))
      const owned = sources.flatMap(({ file, text }) => Array.from(text.matchAll(/new Map<string, Map<string, \w+>>/gu), () => file))
      assert.deepStrictEqual(owned, ['read-ledger.ts'], 'the ledger owns the only per-owner receipt map')

      const used = sources.find(({ file }) => file === 'file-changed.ts')
      assert.isDefined(used, 'file-changed is the module that reads the ledger')
      if (used === undefined) return
      assert.isFalse(used.text.includes('new Map<'), 'a second map is a second truth about the same read')
      assert.isFalse(used.text.includes('tracking('), 'wrapping the ledger wrote every receipt a second time')
      assert.isFalse(/\.mtime\s*===|\.size\s*===/u.test(used.text), 'the metadata comparison belongs to the ledger')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /**
   * The one map has one way out: a copy, so the next step reads receipts and cannot drop one, which is what would
   * silently turn a stale write into a legal one. The read time is there only when someone asked for it, and it arrives
   * in the record the guard already makes, from the same `File.Info`.
   */
  it.live('hands out a copy of the receipts, with a read time only when it was asked for', () =>
    Effect.gen(function* () {
      const { fs, path, root } = yield* workspace({ files: { 'a.txt': 'alpha\n' } })
      const absolute = path.join(root, 'a.txt')
      const info = yield* fs.stat(absolute)
      const sha256 = yield* contentHash(yield* fs.readFile(absolute))

      const keeping = makeReadLedger({ readAt: true })
      yield* keeping.record(absolute, info, sha256).pipe(withInvocation(agentIn('thread-a')))
      const first = yield* keeping.snapshot('thread-a')
      assert.isFalse(first instanceof Map, 'a map would let a caller drop a receipt and allow a blind write')
      assert.deepStrictEqual(
        first.map(([file]) => file),
        [absolute],
        'the receipt names the absolute path the tools resolve to',
      )
      assert.notStrictEqual(first, yield* keeping.snapshot('thread-a'), 'every call is a fresh copy')
      assert.deepStrictEqual(yield* keeping.snapshot('thread-b'), [], 'receipts are per thread, as the write guard reads them')
      assert.isNumber(first[0]?.[1].readAt, 'enabled, a receipt carries the moment it was read')

      // Off: the same map, the same record, and no clock read at all.
      const plain = makeReadLedger()
      yield* plain.record(absolute, info, sha256).pipe(withInvocation(agentIn('thread-a')))
      assert.isUndefined((yield* plain.snapshot('thread-a'))[0]?.[1].readAt, 'off, a receipt carries no time')
    }),
  )

  it.live('is off by default, so a step that never enabled it reads nothing extra', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ files: { 'a.txt': 'alpha\n' }, plugins: [collector] })
      const as = withInvocation(agentIn('thread-off', root))
      yield* kernel.invoke(fsRead, { path: 'a.txt' }).pipe(as)
      yield* fs.writeFileString(path.join(root, 'a.txt'), 'changed outside\n')
      assert.deepStrictEqual(yield* snapshot(kernel, root, 'thread-off'), [])
      // A write through the tools still works exactly as before: the feature adds no guard.
      yield* kernel.invoke(fsWrite, { path: 'n.txt', content: 'new\n' }).pipe(as)
    }),
  )
})
