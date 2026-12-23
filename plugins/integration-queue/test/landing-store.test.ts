import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, type Path, Schema, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { LedgerFormat } from '../src/landing-ledger.ts'
import { ClaimInput } from '../src/landing-store-model.ts'
import { makeLocalLandingStore } from '../src/landing-store-local.ts'

/**
 * The shared landing store (plans/work/shared-landing-store.md S2) over the local ledger: any host claims a batch on a
 * time-limited lease, one lease at a time holds the fenced push turn, an expired lease gives its lines back, and every
 * row lands in ledger.tsv as landq.sh writes it.
 */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-landing-store-' })
  const store = yield* makeLocalLandingStore({ directory, lockRetryMillis: 1, lockTries: 3, lockStaleMillis: 3_600_000 })
  const ledger = Effect.map(fs.readFileString(`${directory}/ledger.tsv`), text => LedgerFormat.rows(text))

  return { fs, directory, store, ledger }
})

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('landing store (local ledger)', () => {
  it.effect('two hosts claim disjoint batches and gate side by side', () =>
    run(
      Effect.gen(function* () {
        const { store, ledger } = yield* fixture
        for (const branch of ['a', 'b', 'c']) yield* store.enqueue({ branch, by: 'me' })
        const one = yield* store.claim({ host: 'm1', max: 2, leaseMillis: 60_000 })
        const two = yield* store.claim({ host: 'cachyos', max: 2, leaseMillis: 60_000 })
        const none = yield* store.claim({ host: 'm1', max: 2, leaseMillis: 60_000 })
        assert.deepStrictEqual(one._tag === 'Claimed' ? [one.lease, one.lines.map(line => line.branch)] : one, ['L1', ['a', 'b']])
        assert.deepStrictEqual(two._tag === 'Claimed' ? [two.lease, two.lines.map(line => line.branch)] : two, ['L2', ['c']])
        assert.strictEqual(none._tag, 'Empty')
        const rows = yield* ledger
        assert.deepStrictEqual(
          rows.filter(row => row.state === 'running').map(row => `${row.branch} ${row.detail}`),
          ['a batch of 2 on m1 (lease L1)', 'b batch of 2 on m1 (lease L1)', 'c batch of 1 on cachyos (lease L2)'],
        )
      }),
    ),
  )

  it.effect('claims the chosen seqs still queued, in queue order, and never tops up', () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* fixture
        for (const branch of ['a', 'b', 'c', 'd']) yield* store.enqueue({ branch, by: 'me' })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 60_000, seqs: [2] })
        const partial = yield* store.claim({ host: 'cachyos', max: 8, leaseMillis: 60_000, seqs: [3, 2, 1] })
        assert.deepStrictEqual(partial._tag === 'Claimed' ? partial.lines.map(line => line.seq) : partial, [1, 3])
      }),
    ),
  )

  it.effect('refuses a claim from a host with no name, so the lease it records names who holds it', () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(Schema.decodeUnknownEffect(ClaimInput)({ host: '', max: 1, leaseMillis: 60_000 }))
      assert.strictEqual(refused._tag, 'SchemaError', 'an empty host cannot claim: the ledger line would name nobody')
      // The same claim with a name decodes, so the refusal is the empty host and not the fixture.
      const accepted = yield* Schema.decodeUnknownEffect(ClaimInput)({ host: 'm1', max: 1, leaseMillis: 60_000 })
      assert.strictEqual(accepted.host, 'm1')
    }),
  )

  it.effect('only one lease holds the push turn, and the fence rises with every grant', () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* fixture
        yield* store.enqueue({ branch: 'a', by: 'me' })
        yield* store.enqueue({ branch: 'b', by: 'me' })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 60_000 })
        yield* store.claim({ host: 'cachyos', max: 1, leaseMillis: 60_000 })
        const first = yield* store.pushTurn({ lease: 'L1', host: 'm1' })
        const busy = yield* store.pushTurn({ lease: 'L2', host: 'cachyos' })
        assert.deepStrictEqual(first, { _tag: 'Granted', fence: 1 })
        assert.deepStrictEqual(busy, { _tag: 'Busy', lease: 'L1', host: 'm1' })
        assert.deepStrictEqual(yield* store.settle({ lease: 'L1', host: 'm1', rows: [{ seq: 1, state: 'pushed', detail: 'PUSHED abc' }], fence: 1 }), {
          _tag: 'Settled',
        })
        assert.deepStrictEqual(yield* store.pushTurn({ lease: 'L2', host: 'cachyos' }), { _tag: 'Granted', fence: 2 })
      }),
    ),
  )

  it.effect('an expired lease gives its lines back and its stale holder can neither push nor settle', () =>
    run(
      Effect.gen(function* () {
        const { store, ledger } = yield* fixture
        yield* store.enqueue({ branch: 'a', by: 'me' })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 1_000 })
        yield* store.pushTurn({ lease: 'L1', host: 'm1' })
        yield* TestClock.adjust(1_001)
        const retaken = yield* store.claim({ host: 'cachyos', max: 1, leaseMillis: 60_000 })
        assert.deepStrictEqual(retaken._tag === 'Claimed' ? [retaken.lease, retaken.lines.map(line => line.branch)] : retaken, ['L2', ['a']])
        assert.deepStrictEqual(yield* store.renew({ lease: 'L1', host: 'm1', leaseMillis: 60_000 }), { _tag: 'Lost' })
        assert.deepStrictEqual(yield* store.settle({ lease: 'L1', host: 'm1', rows: [{ seq: 1, state: 'pushed', detail: 'PUSHED x' }], fence: 1 }), {
          _tag: 'Lost',
        })
        // The expired holder's turn went with its lease: the new holder gets the next fence, never the old one.
        assert.deepStrictEqual(yield* store.pushTurn({ lease: 'L2', host: 'cachyos' }), { _tag: 'Granted', fence: 2 })
        assert.deepStrictEqual(yield* store.settle({ lease: 'L2', host: 'cachyos', rows: [{ seq: 1, state: 'pushed', detail: 'PUSHED y' }], fence: 1 }), {
          _tag: 'Fenced',
          fence: 2,
        })
        const rows = yield* ledger
        assert.include(
          rows.map(row => `${row.state} ${row.detail}`),
          'queued requeued: lease L1 on m1 expired',
        )
      }),
    ),
  )

  it.effect('a renewed lease outlives its first expiry', () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* fixture
        yield* store.enqueue({ branch: 'a', by: 'me' })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 1_000 })
        yield* TestClock.adjust(900)
        assert.strictEqual((yield* store.renew({ lease: 'L1', host: 'm1', leaseMillis: 1_000 }))._tag, 'Renewed')
        yield* TestClock.adjust(900)
        assert.strictEqual((yield* store.claim({ host: 'cachyos', max: 1, leaseMillis: 1_000 }))._tag, 'Empty')
      }),
    ),
  )

  it.effect('a refusal ends the lines, a host failure queues them for another host', () =>
    run(
      Effect.gen(function* () {
        const { store, ledger } = yield* fixture
        yield* store.enqueue({ branch: 'a', by: 'me' })
        yield* store.enqueue({ branch: 'b', by: 'me' })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 60_000 })
        yield* store.claim({ host: 'cachyos', max: 1, leaseMillis: 60_000 })
        yield* store.settle({ lease: 'L1', host: 'm1', rows: [{ seq: 1, state: 'refused', detail: 'NOT_PUSHED gate=lint' }] })
        yield* store.settle({ lease: 'L2', host: 'cachyos', rows: [{ seq: 2, state: 'host-failed', detail: 'ssh timeout' }] })
        const snapshot = yield* store.snapshot
        assert.deepStrictEqual(
          snapshot.lines.map(line => [line.branch, line.state, line.detail]),
          [['b', 'queued', 'requeued: cachyos failed: ssh timeout']],
        )
        assert.deepStrictEqual(snapshot.leases, [])
        assert.strictEqual((yield* store.enqueue({ branch: 'a', by: 'me' }))._tag, 'Queued')
        // The failure keeps its own row: the rules that count host failures read it, not the requeue's words.
        assert.include(
          (yield* ledger).map(row => `${String(row.seq)} ${row.state} ${row.detail}`),
          '2 host-failed ssh timeout',
        )
      }),
    ),
  )

  // Planted fault: one verdict for the whole lease (the shape before) cannot say this, and would push the refused line.
  it.effect('a split batch settles each line with its own rows, and a line nobody settled is queued again', () =>
    run(
      Effect.gen(function* () {
        const { store, ledger } = yield* fixture
        for (const branch of ['a', 'b', 'c', 'd']) yield* store.enqueue({ branch, by: 'me' })
        yield* store.claim({ host: 'm1', max: 3, leaseMillis: 60_000 })
        const rows = [
          { seq: 1, state: 'running', detail: 'gating 1 line after a split' },
          { seq: 1, state: 'pushed', detail: 'PUSHED abc' },
          { seq: 2, state: 'refused', detail: 'NOT_PUSHED gate=lint' },
          { seq: 4, state: 'refused', detail: 'a line another host may claim' },
        ] as const
        assert.deepStrictEqual(yield* store.settle({ lease: 'L1', host: 'm1', rows }), { _tag: 'Fenced', fence: 0 }, 'a push needs the turn')
        assert.deepStrictEqual(
          (yield* store.snapshot).lines.map(line => line.state),
          ['running', 'running', 'running', 'queued'],
          'a fenced settle writes nothing, not even the refusal beside the push',
        )
        yield* store.pushTurn({ lease: 'L1', host: 'm1' })
        assert.deepStrictEqual(yield* store.settle({ lease: 'L1', host: 'm1', rows, fence: 1 }), { _tag: 'Settled' })
        assert.deepStrictEqual(
          (yield* store.snapshot).lines.map(line => [line.seq, line.state, line.detail]),
          [
            [3, 'queued', 'requeued: m1 gave the line back without a verdict'],
            [4, 'queued', 'by=me'],
          ],
        )
        assert.deepStrictEqual(
          (yield* ledger).filter(row => row.seq === 1).map(row => row.state),
          ['queued', 'running', 'running', 'pushed'],
          'the ledger keeps every row the host wrote, in order',
        )
      }),
    ),
  )

  it.effect('a turn given back goes to the next host, and its old fence can no longer record a push', () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* fixture
        for (const branch of ['a', 'b']) yield* store.enqueue({ branch, by: 'me' })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 60_000 })
        yield* store.claim({ host: 'cachyos', max: 1, leaseMillis: 60_000 })
        yield* store.pushTurn({ lease: 'L1', host: 'm1' })
        assert.deepStrictEqual(yield* store.releaseTurn({ lease: 'L2', host: 'cachyos' }), { _tag: 'NotHeld' }, 'only the holder gives it back')
        assert.deepStrictEqual(yield* store.releaseTurn({ lease: 'L1', host: 'm1' }), { _tag: 'Released' })
        assert.deepStrictEqual(yield* store.pushTurn({ lease: 'L2', host: 'cachyos' }), { _tag: 'Granted', fence: 2 })
        const late = yield* store.settle({ lease: 'L1', host: 'm1', rows: [{ seq: 1, state: 'pushed', detail: 'PUSHED abc' }], fence: 1 })
        assert.deepStrictEqual(late, { _tag: 'Fenced', fence: 2 })
        assert.strictEqual((yield* store.renew({ lease: 'L1', host: 'm1', leaseMillis: 60_000 }))._tag, 'Renewed', 'the batch keeps its lease')
      }),
    ),
  )

  it.effect('a refused line opens again at its own place, unless its branch is queued under a newer number', () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* fixture
        for (const branch of ['a', 'b', 'c']) yield* store.enqueue({ branch, by: 'me' })
        yield* store.mark({ seq: 1, branch: 'a', state: 'refused', detail: 'red' })
        yield* store.mark({ seq: 2, branch: 'b', state: 'refused', detail: 'red' })
        yield* store.enqueue({ branch: 'b', by: 'me' })
        assert.deepStrictEqual(yield* store.mark({ seq: 1, branch: 'a', state: 'queued', detail: 'reopened' }), { _tag: 'Marked' })
        assert.deepStrictEqual(yield* store.mark({ seq: 2, branch: 'b', state: 'queued', detail: 'reopened' }), {
          _tag: 'Already',
          seq: 4,
          state: 'queued',
        })
        assert.deepStrictEqual(
          (yield* store.snapshot).lines.map(line => line.seq),
          [1, 3, 4],
        )
        assert.deepStrictEqual(yield* store.mark({ seq: 9, branch: 'z', state: 'queued', detail: 'x' }), { _tag: 'Unknown', nextSeq: 5 })
      }),
    ),
  )

  it.effect('a queue moves in with its numbers, and a ledger that is behind or a live lease refuses it', () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* fixture
        yield* store.enqueue({ branch: 'old', by: 'me' })
        const lines = [{ seq: 7, branch: 'a', state: 'queued', detail: 'by=me' }] as const
        assert.deepStrictEqual(yield* store.adopt({ by: 'm4', nextSeq: 1, lines: [] }), { _tag: 'InUse', nextSeq: 2, leases: 0 })
        assert.deepStrictEqual(yield* store.adopt({ by: 'm4', nextSeq: 8, lines }), { _tag: 'Adopted' })
        assert.deepStrictEqual(
          (yield* store.snapshot).lines.map(line => [line.seq, line.branch]),
          [[7, 'a']],
          'a line an earlier move left open is ended, not landed beside its successor',
        )
        assert.deepStrictEqual(yield* store.enqueue({ branch: 'b', by: 'me' }), { _tag: 'Queued', seq: 8 })
        yield* store.claim({ host: 'm1', max: 1, leaseMillis: 60_000 })
        assert.deepStrictEqual(yield* store.adopt({ by: 'm4', nextSeq: 9, lines }), { _tag: 'InUse', nextSeq: 9, leases: 1 })
      }),
    ),
  )

  it.effect("leaves the legacy consumer's running lines alone", () =>
    run(
      Effect.gen(function* () {
        const { fs, directory, store } = yield* fixture
        yield* fs.writeFileString(
          `${directory}/ledger.tsv`,
          '7\t2026-12-20 10:00:00\tx\tqueued\tby=me\n7\t2026-12-20 10:01:00\tx\trunning\tbatch of 1 on m1 (lane 1) mode=selected\n',
        )
        yield* TestClock.adjust(86_400_000)
        assert.strictEqual((yield* store.claim({ host: 'cachyos', max: 1, leaseMillis: 1_000 }))._tag, 'Empty')
        assert.deepStrictEqual(yield* store.enqueue({ branch: 'y', by: 'me' }), { _tag: 'Queued', seq: 8 })
        assert.deepStrictEqual(yield* store.cancel({ key: 'x', by: 'me' }), { _tag: 'Running', seq: 7 })
      }),
    ),
  )
})
