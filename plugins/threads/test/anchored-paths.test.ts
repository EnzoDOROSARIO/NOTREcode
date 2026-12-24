import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Ref, Stream } from 'effect'
import { AnchoredPaths } from '../src/ui/anchored-paths.ts'

/** The files an anchored answer is asked about at its revision: what its links and code spans open, as the page draws them. */
describe('AnchoredPaths', () => {
  it('reads the workspace paths an answer links or puts in a code span, relative to the repository and once each', () => {
    const text = [
      'Changed [add](./src/add.ts:42) and `src/add.ts#L3`, see `docs/x.md`.',
      'Not files: `runs.list`, `jj:kxqpmzvw`, [site](https://example.com/a.ts), `/tmp/out.log`, [up](../other/a.ts).',
    ].join('\n')
    assert.deepStrictEqual(AnchoredPaths.pathsOf(text), ['src/add.ts', 'docs/x.md'])
  })

  it('leaves an absolute path, a home path and one above the workspace to open the current file', () => {
    assert.deepStrictEqual(['/tmp/a.ts', '~/a.ts', '../a.ts', './a.ts', 'a/b.ts'].map(AnchoredPaths.repoPath), [
      undefined,
      undefined,
      undefined,
      'a.ts',
      'a/b.ts',
    ])
  })

  it.effect('asks for the revision by the key an answer carries, and by the revision itself for an older answer', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<unknown>>([])
      const client: KernelClient['Service'] = {
        participant: { id: 'local', kind: 'human' },
        invoke: operation => Effect.die(`no ${operation.id} in this test`),
        invokeById: (operation, input) =>
          Effect.as(
            Ref.update(asked, all => [...all, { operation, input }]),
            { commitId: 'c0ffee1234', present: ['src/add.ts'] },
          ),
        stream: () => Stream.empty,
        generations: Stream.empty,
        status: Stream.empty,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      }
      const answer = { threadId: 't1', text: 'See `src/add.ts`.', failures: 0 }
      const reads = yield* AnchoredPaths.read([
        { ...answer, messageId: 'm1', anchor: { key: 'k1' } },
        { ...answer, messageId: 'm2', anchor: { changeId: 'kxqpmzvw', commitId: 'c0ffee12' } },
      ]).pipe(Effect.provideService(KernelClient, client))
      const read = { commitId: 'c0ffee1234', present: ['src/add.ts'], failures: 0 }
      assert.deepStrictEqual(reads, { m1: read, m2: read })
      assert.sameDeepMembers(
        [...(yield* Ref.get(asked))],
        [
          { operation: 'vcs.paths', input: { thread: 't1', revision: 'anchor:k1', paths: ['src/add.ts'] } },
          { operation: 'vcs.paths', input: { thread: 't1', revision: 'c0ffee12', fallback: 'kxqpmzvw', paths: ['src/add.ts'] } },
        ],
      )
    }),
  )
})
