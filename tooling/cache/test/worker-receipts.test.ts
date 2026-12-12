import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { checkReceipts, WorkerReceipt } from '../worker-receipts.ts'

/**
 * Two enrolled worker homes read and write one shared result cache. The evidence is a pair of receipts: one worker that
 * earned passes, one that was served them from an empty local store, and the checker here is what makes the claim a
 * fact — it refuses a pair that one home signed for both machines, a pair on different commits or toolchains, a hit the
 * wire never answered, a red run, an empty unit project and a run the pinned CLI reported an unhandled error from. Each
 * case below is a way a rollout could look live while nothing was actually shared or actually green.
 */

type Receipt = typeof WorkerReceipt.Type

const reviewed = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const later = 'b2c3d4e5f60718293a4b5c6d7e8f9012345678a1'

const toolchain = {
  node: 'v24.11.1',
  platform: 'linux-x64',
  installed: `installed sha256:${'c'.repeat(64)}`,
}

const homeA = `sha256:${'1'.repeat(32)}`
const homeB = `sha256:${'2'.repeat(32)}`

const signerA = { name: 'vibe-linux-a', publicKey: 'A'.repeat(44) }
const signerB = { name: 'vibe-linux-b', publicKey: 'B'.repeat(44) }

const key = (fill: string) => fill.repeat(64)

/** A gate the worker ran: no `hit`, so the process earned the pass and the store took a PUT. */
const ran = (task: string, fill: string): Receipt['gates'][number] => ({ task, key: key(fill), ok: true, exit: 0 })

/** A gate the store served: `hit` names the machine whose signed pass answered. */
const served = (task: string, fill: string, from: string): Receipt['gates'][number] => ({ task, key: key(fill), ok: true, hit: from, exit: 0 })

/** Worker A: an ordinary local store, so it earned every pass it holds and read nothing. */
const earning: Receipt = {
  version: 2,
  worker: { home: homeA, signer: signerA, localEntries: 812 },
  base: { sha: reviewed, toolchain },
  remote: { endpoints: ['https://cache.notrecode.test'], team: 'notrecode', credential: 'read-write' },
  wire: { gets: 0, hits: 0, misses: 0, refused: 0, puts: 4 },
  gates: [ran('typecheck', '1'), ran('fmt', '2')],
  unit: { files: 12, hits: 0, ran: 12, failed: [], stored: 12, exit: 0, notes: [] },
}

/** Worker B: its own home with an empty local store, reading the one coordinator under a read-only credential. */
const consuming: Receipt = {
  version: 2,
  worker: { home: homeB, signer: signerB, localEntries: 0 },
  base: { sha: reviewed, toolchain },
  remote: { endpoints: ['https://cache.notrecode.test'], team: 'notrecode', credential: 'read' },
  wire: { gets: 3, hits: 3, misses: 0, refused: 0, puts: 0 },
  gates: [served('typecheck', '1', signerA.name), served('fmt', '2', signerA.name)],
  unit: { files: 12, hits: 12, ran: 0, failed: [], stored: 0, exit: 0, notes: [] },
}

const pair = (consumer: Receipt = consuming): ReadonlyArray<Receipt> => [earning, consumer]

/** A consumer whose one claim is wrong, so the message under test is the only thing that changed. */
const broken = (over: (receipt: Receipt) => Receipt): ReadonlyArray<Receipt> => pair(over(consuming))

const only = (receipts: ReadonlyArray<Receipt>) => {
  const verdict = checkReceipts({ receipts, expected: { sha: reviewed, toolchain } })
  assert.isFalse(verdict.ok, 'the checker accepts a receipt pair it must refuse')
  return verdict.problems.join('\n')
}

describe('worker cache receipts', () => {
  it('accepts an empty local store that was served what another worker earned', () => {
    const verdict = checkReceipts({ receipts: pair(), expected: { sha: reviewed, toolchain } })
    assert.deepStrictEqual(verdict.problems, [])
    assert.isTrue(verdict.ok)
  })

  it('refuses two receipts from one home, one signer or one store', () => {
    assert.match(only(broken(consumer => ({ ...consumer, worker: { ...consumer.worker, home: homeA } }))), /home/u)
    assert.match(only(broken(consumer => ({ ...consumer, worker: { ...consumer.worker, signer: signerA } }))), /signer/u)
    // Two signers on one store: the consumer's local entries are its own writes, so the "hit" is not sharing.
    assert.match(only(broken(consumer => ({ ...consumer, worker: { ...consumer.worker, localEntries: 12 } }))), /empty local store|served from itself/u)
  })

  it('refuses a pair that is not on one reviewed commit and one toolchain', () => {
    assert.match(only(broken(consumer => ({ ...consumer, base: { ...consumer.base, sha: later } }))), /commit/u)
    assert.match(only(broken(consumer => ({ ...consumer, base: { ...consumer.base, toolchain: { ...toolchain, node: 'v22.0.0' } } }))), /toolchain/u)
    const moved = checkReceipts({ receipts: pair(), expected: { sha: later } })
    assert.isFalse(moved.ok, 'receipts for one commit pass a check that names another')
    assert.match(moved.problems.join('\n'), /reviewed/u)
  })

  it('refuses a hit the wire never answered, one served by the reader itself, or one a refused read produced', () => {
    // The store answered misses only: what the receipt calls a hit was a rerun.
    assert.match(only(broken(consumer => ({ ...consumer, wire: { gets: 3, hits: 0, misses: 3, refused: 0, puts: 0 } }))), /GET|hit/u)
    // A gate "served" by the machine that wrote it is a local read, not the shared lane.
    assert.match(
      only(
        broken(consumer => ({
          ...consumer,
          gates: [served('typecheck', '1', signerB.name), served('fmt', '2', signerB.name)],
        })),
      ),
      /another worker|own/u,
    )
    // A wrong or absent read credential falls back cold: a refused read is never a hit.
    assert.match(only(broken(consumer => ({ ...consumer, wire: { ...consumer.wire, refused: 1 } }))), /credential|refused/u)
    assert.match(only(broken(consumer => ({ ...consumer, remote: { ...consumer.remote, credential: 'none' } }))), /credential/u)
  })

  it('reads a shared coordinator out of any endpoint either worker listed, and refuses two disjoint lanes', () => {
    const expected = { sha: reviewed, toolchain }
    // The reader lists its own coordinator and the writer's: one common endpoint is what a hit can cross.
    const two = {
      ...consuming,
      remote: { ...consuming.remote, endpoints: ['https://cache-b.notrecode.test', 'https://cache.notrecode.test'] },
    }
    assert.deepStrictEqual(checkReceipts({ receipts: pair(two), expected }).problems, [])
    // Two lanes that never meet look live (each side has a coordinator) and prove nothing.
    const apart = { ...consuming, remote: { ...consuming.remote, endpoints: ['https://cache-b.notrecode.test'] } }
    assert.match(only(pair(apart)), /coordinator/u)
    const otherTeam = { ...consuming, remote: { ...consuming.remote, team: 'someone-else' } }
    assert.match(only(pair(otherTeam)), /coordinator|team/u)
  })

  it('refuses a receipt naming one endpoint or none: version 2 records the list the client read from', () => {
    const v1 = { ...earning, version: 1, remote: { endpoint: 'https://cache.notrecode.test', team: 'notrecode', credential: 'read-write' } }
    assert.isFalse(Schema.is(WorkerReceipt)(v1), 'a version 1 receipt')
    const empty = { ...earning, remote: { ...earning.remote, endpoints: [] } }
    assert.isFalse(Schema.is(WorkerReceipt)(empty), 'a receipt listing no endpoint')
    assert.isTrue(Schema.is(WorkerReceipt)(earning))
  })

  it('refuses a red run: a nonzero exit, a failed file, an empty project, an unhandled error at exit 0', () => {
    assert.match(only(broken(consumer => ({ ...consumer, gates: [...consumer.gates.slice(0, 1), { ...ran('fmt', '2'), exit: 1 }] }))), /exit/u)
    assert.match(only(broken(consumer => ({ ...consumer, unit: { ...consumer.unit, exit: 2 } }))), /exit/u)
    assert.match(only(broken(consumer => ({ ...consumer, unit: { ...consumer.unit, failed: ['tooling/cache/test/x.test.ts'] } }))), /failed/u)
    assert.match(only(broken(consumer => ({ ...consumer, unit: { ...consumer.unit, files: 0, hits: 0, ran: 0 } }))), /files|empty/u)
    // The pinned cache CLI reports an unhandled error in `notes` and can still exit 0: the cache stored nothing.
    assert.match(
      only(broken(consumer => ({ ...consumer, unit: { ...consumer.unit, notes: ['2 unhandled error(s): nothing from this run was cached'] } }))),
      /unhandled/u,
    )
  })

  it('refuses a receipt that writes with a read-only credential', () => {
    assert.match(only(broken(consumer => ({ ...consumer, wire: { ...consumer.wire, puts: 2 } }))), /write|PUT/u)
  })
})
