import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console } from 'effect'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, type Scope } from 'effect'
import { backlogCreate, backlogGet, backlogUpdate } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * What fifty description edits cost a read (`plans/work/backlog-versions.md`, review of ask00043): the item's earlier
 * versions are worth keeping, and they must not make `backlog.get` — which every page load, every agent and every list
 * read calls — a megabyte. Each value past `ItemVersions.inlineLimit` travels as its size, and `backlog.version` reads
 * the text when a person asks for it (`version-history.test.ts`). The store is the real one, in a scratch home.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 60_000) // fifty edits through the real store

/** A description of ten thousand characters, different at the front so every edit is a change of its own. */
const body = (index: number) => `${index} ${'the same words over and over. '.repeat(340)}`.slice(0, 10_000)

describe('what a long description costs to read', () => {
  live('fifty edits of ten thousand characters stay out of backlog.get, which names each size instead', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Fifty edits', body: body(0) })
          // One after another: each write lands on the revision the one before it left.
          yield* Effect.forEach(
            Array.from({ length: 50 }, (_, index) => index + 1),
            edit => kernel.invoke(backlogUpdate, { id: item.id, body: body(edit) }),
            {
              discard: true,
            },
          )

          const detail = yield* kernel.invoke(backlogGet, { id: item.id })
          const bytes = JSON.stringify(detail).length
          const versions = detail.activity.filter(entry => entry.changes.length > 0)
          yield* Console.log(
            `backlog.get of an item with 50 edits of a 10,000-character description: ${bytes.toLocaleString('en-US')} bytes (${versions.length} versions)`,
          )

          assert.strictEqual(versions.length, 50)
          assert.strictEqual(detail.item.body.length, 10_000, 'the item itself still carries its own description')
          assert.deepStrictEqual(
            versions.map(entry => entry.changes.map(change => change.long !== undefined && change.before === null && change.after === null)),
            versions.map(() => [true]),
            'every kept description is named by its size, never by its text',
          )
          // Ten kilobytes of item, plus fifty rows of about a hundred bytes each: not the megabyte the texts would be.
          assert.isBelow(bytes, 40_000, `backlog.get answers ${bytes.toLocaleString('en-US')} bytes for 50 edits of 10,000 characters`)
          assert.isAtLeast(versions[0]?.changes[0]?.long?.after ?? 0, 9_000, 'and the size is the size of that text')
        }),
      )
    }),
  )
})
