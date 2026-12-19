import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema } from 'effect'

/** A fresh SQLite file per test; scoped to the test that created it. */
export const database = temporaryDatabase('guards.db')

type Json = typeof Schema.Json.Type

const Page = Schema.Struct({ items: Schema.Array(Schema.Json), next: Schema.NullOr(Schema.String), total: Schema.optionalKey(Schema.Int) })
type Page = typeof Page.Type

/** The world a guard reads: a page of pull requests, a read that fails, and a mutation a guard must never call. */
const fixturePrs = defineOperation({ id: 'fixture.prs', kind: 'query', description: 'Pull requests.', input: Schema.Struct({}), output: Page })
const fixtureBroken = defineOperation({
  id: 'fixture.broken',
  kind: 'query',
  description: 'Always fails.',
  input: Schema.Struct({}),
  output: Schema.Json,
  error: Schema.String,
})
const fixtureMerge = defineOperation({ id: 'fixture.merge', kind: 'mutation', description: 'Merges.', input: Schema.Struct({}), output: Schema.Json })

export const fixture = (page: Ref.Ref<Page>, calls: Ref.Ref<number>) =>
  definePlugin({
    id: 'fixture',
    version: '0.1.0',
    operations: [fixturePrs, fixtureBroken, fixtureMerge],
    setup: Effect.succeed([
      contribute(fixturePrs).impl({
        name: 'ref',
        strength: 'default',
        run: () =>
          Effect.andThen(
            Ref.update(calls, count => count + 1),
            Ref.get(page),
          ),
      }),
      contribute(fixtureBroken).impl({ name: 'ref', strength: 'default', run: () => Effect.fail('upstream is down') }),
      contribute(fixtureMerge).impl({ name: 'ref', strength: 'default', run: () => Effect.succeed<Json>(null) }),
    ]),
  })

/**
 * A landing queue whose entry status is a closed enum, `statuses`: a later plugin version can add a value (`host-failed`)
 * the guard's author never sorted, the C0 false `met` (plan 32 §6.9).
 */
export const queueFixture = (input: { readonly statuses: readonly [string, ...Array<string>]; readonly entries: Ref.Ref<ReadonlyArray<Json>> }) => {
  const Entry = Schema.Struct({ id: Schema.String, status: Schema.Literals(input.statuses) })
  const queue = defineOperation({
    id: 'fixture.queue',
    kind: 'query',
    description: 'The landing queue.',
    input: Schema.Struct({}),
    output: Schema.Struct({ entries: Schema.Array(Entry) }),
  })

  return definePlugin({
    id: 'fixture-queue',
    version: '0.1.0',
    operations: [queue],
    setup: Effect.succeed([
      contribute(queue).impl({
        name: 'ref',
        strength: 'default',
        run: () =>
          Effect.flatMap(Ref.get(input.entries), entries => Schema.decodeUnknownEffect(Schema.Struct({ entries: Schema.Array(Entry) }))({ entries })).pipe(
            Effect.orDie,
          ),
      }),
    ]),
  })
}

const Freshness = Schema.Literals(['current', 'stale', 'unknown'])
const Receipt = Schema.Struct({
  done: Schema.Boolean,
  freshness: Freshness,
  reason: Schema.String,
  run: Schema.NullOr(Schema.Struct({ id: Schema.String, startedAt: Schema.Int, status: Schema.Literals(['passed', 'failed']) })),
})

export type Receipt = typeof Receipt.Type

/** `checks.done` as project-checks answers it, from a Ref: the receipt a `Checks` read decides on. */
export const receiptFixture = (receipt: Ref.Ref<Receipt>) => {
  const done = defineOperation({
    id: 'checks.done',
    kind: 'query',
    description: 'The newest receipt.',
    input: Schema.Struct({ threadId: Schema.String }),
    output: Receipt,
  })

  return definePlugin({
    id: 'fixture-checks',
    version: '0.1.0',
    operations: [done],
    setup: Effect.succeed([contribute(done).impl({ name: 'ref', strength: 'default', run: () => Ref.get(receipt) })]),
  })
}
