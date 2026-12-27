import { assert, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { endedSession, inspectEnded, removeUnchanged, sweepAllowance } from '../src/ended-session.ts'

const opened = { _tag: 'Opened', token: 'test' }
const line = { _tag: 'Line', seq: 1, text: 'answer' }
const ack = { _tag: 'Ack', seq: 1 }
const proof = { pid: 123, threadId: 'thread', keeperId: 'session-123' }
const exit = { _tag: 'Exit', exitCode: 0, signal: null, stderr: [], settled: proof }
const read = (...entries: readonly unknown[]) => {
  const state = endedSession()
  return entries.every(entry => state.accept(JSON.stringify(entry))) ? state.proof() : undefined
}

it('requires a complete acknowledged stream and affirmative keeper evidence', () => {
  assert.deepStrictEqual(read(opened, line, ack, exit), proof)
  for (const entries of [
    [opened, line, exit],
    [opened, line, ack, { ...exit, settled: undefined }],
    [opened, line, ack, exit, ack],
    [opened, line, ack, { ...line, seq: 2 }, exit],
    [opened, { ...line, seq: 2 }, { ...ack, seq: 2 }, exit],
    [opened, line, { ...ack, seq: 2 }, exit],
    [opened, line, {}, ack, exit],
  ])
    assert.isUndefined(read(...entries))
})

it.live('gives a 40 MiB spool a turn alone and keeps only one row across chunks', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const file = path.join(home, 'session-123.spool.jsonl')
    const row = (value: { _tag: string; [key: string]: string | number | null | undefined | typeof proof | readonly string[] }) => JSON.stringify(value) + '\n'
    const text = 'x'.repeat(64 * 1024)
    yield* fs.writeFileString(file, row(opened))
    for (let seq = 1; seq <= 640; seq += 1) yield* fs.writeFileString(file, row({ ...line, seq, text }), { flag: 'a' })
    yield* fs.writeFileString(file, row({ ...ack, seq: 640 }), { flag: 'a' })
    const end = (yield* fs.stat(file)).size
    assert.isAbove(Number(end), 40 * 1024 * 1024)
    assert.equal(sweepAllowance(0, Number(end)), Number(end) * 2)
    assert.equal(sweepAllowance(100, Number(end)), 0)
    yield* fs.writeFileString(file, row({ ...exit, settled: undefined }), { flag: 'a' })
    assert.isUndefined(yield* inspectEnded(file))
    assert.isTrue(yield* fs.exists(file))
    yield* fs.truncate(file, Number(end))
    yield* fs.writeFileString(file, row(exit), { flag: 'a' })
    const seen = yield* inspectEnded(file)
    if (!seen) return assert.fail('expected proof')
    assert.isBelow(seen.peak, 128 * 1024)
    assert.isFalse(yield* removeUnchanged(file, { ...seen, digest: 'wrong' }))
    assert.isTrue(yield* removeUnchanged(file, seen))
    assert.isFalse(yield* fs.exists(file))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
