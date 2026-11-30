import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { WorkflowInvalid } from '../src/contracts.ts'
import { plan } from '../src/plan.ts'

const ids = (layers: ReadonlyArray<ReadonlyArray<{ readonly id: string }>>) => layers.map(layer => layer.map(step => step.id))

describe('a workflow plan', () => {
  it.effect('fails naming the cycle when two steps wait for each other', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        plan({
          steps: [
            { id: 'a', prompt: 'a', dependsOn: ['b'] },
            { id: 'b', prompt: 'b', dependsOn: ['a'] },
          ],
        }),
      )
      assert.instanceOf(failure, WorkflowInvalid)
      assert.include(failure.message, 'a → b → a')
    }),
  )

  it.effect('fails naming the cycle a step takes three hops to close', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        plan({
          steps: [
            { id: 'a', prompt: 'a', dependsOn: ['b'] },
            { id: 'b', prompt: 'b', dependsOn: ['c'] },
            { id: 'c', prompt: 'c', dependsOn: ['a'] },
          ],
        }),
      )
      assert.include(failure.message, 'a → b → c → a')
    }),
  )

  it.effect('puts independent steps in the first layer and their dependents in the next', () =>
    Effect.gen(function* () {
      const planned = yield* plan({
        steps: [
          { id: 'a', prompt: 'a' },
          { id: 'b', prompt: 'b', dependsOn: ['a'] },
          { id: 'c', prompt: 'c' },
        ],
      })
      assert.deepStrictEqual(ids(planned.layers), [['a', 'c'], ['b']])
    }),
  )

  it.effect('fails when two steps share an id', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        plan({
          steps: [
            { id: 'a', prompt: 'first' },
            { id: 'a', prompt: 'second' },
          ],
        }),
      )
      assert.include(failure.message, 'a')
      assert.include(failure.message, 'id')
    }),
  )

  it.effect('fails when a step depends on one that is not in the workflow', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(plan({ steps: [{ id: 'a', prompt: 'a', dependsOn: ['b'] }] }))
      assert.include(failure.message, 'b')
    }),
  )

  it.effect('fails when a prompt embeds an answer it does not wait for', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        plan({
          steps: [
            { id: 'a', prompt: 'a' },
            { id: 'b', prompt: 'use {{steps.a.answer}}' },
          ],
        }),
      )
      assert.include(failure.message, '{{steps.a.answer}}')
      assert.include(failure.hint, 'dependsOn')
    }),
  )
})
