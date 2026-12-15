import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema } from 'effect'
import { type Note, memoryList, memorySearch } from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { addNote, database } from './harness.ts'

/**
 * A rules judge standing in for `decide.ask`, exactly as `rerank.test.ts` loads one: no model, one deterministic rule over
 * the evidence, a real implementation of the seam instead of a mock. It says the new note replaces the old one only when
 * the evidence carries both deploy targets, so a note about deploys in general stays untouched.
 */
const RulesAsk = defineOperation({
  id: 'decide.ask',
  kind: 'mutation',
  description: 'A rules judge: passes when the evidence names both Fly and Render.',
  input: Schema.Struct({
    question: Schema.String,
    criteria: Schema.String,
    evidence: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    verdict: Schema.String,
    reason: Schema.String,
    decidedBy: Schema.String,
    model: Schema.NullOr(Schema.String),
    costMicros: Schema.Int,
  }),
})

/** Counts every question in `calls`, so a test can prove the judge was never asked. `abstains` answers outside the seam. */
const rulesJudge = (options: { readonly calls: Ref.Ref<number>; readonly abstains?: boolean }) =>
  definePlugin({
    id: 'memory-test-supersede-judge',
    version: '0.0.0',
    operations: [RulesAsk],
    setup: Effect.succeed([
      contribute(RulesAsk).impl({
        name: 'rules',
        strength: 'default',
        run: input => {
          const evidence = (input.evidence ?? '').toLowerCase()
          const replaces = evidence.includes('fly') && evidence.includes('render')
          return Ref.update(options.calls, count => count + 1).pipe(
            Effect.as({
              verdict: options.abstains === true ? 'abstain' : replaces ? 'pass' : 'fail',
              reason: replaces ? 'the older note names the deploy target the new one replaces' : 'the older note is about something else',
              decidedBy: 'memory-test/rules-judge',
              model: null,
              costMicros: 0,
            }),
          )
        },
      }),
    ]),
  })

const judgeCalls = (calls: Ref.Ref<number>) => Ref.get(calls)

/** The pair the advice exists for: a decision that changed before the note did. */
const storeRenderThenFly = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const render = yield* addNote(kernel, {
      scope: 'project',
      kind: 'project',
      text: 'Deploys use Render; the release bot pushes to it after green.',
    })
    const fly = yield* addNote(kernel, {
      scope: 'project',
      kind: 'feedback',
      text: 'Deploys use Fly now, not Render; the release bot pushes to it after green.',
    })

    return { render, fly }
  })

const listAll = (kernel: KernelShape) => kernel.invoke(memoryList, {})

const byId = (notes: ReadonlyArray<Note>, id: string): Note => {
  const found = notes.find(note => note.id === id)
  if (found === undefined) throw new Error(`note ${id} is not stored`)
  return found
}

describe('memory.supersedeAdvice', () => {
  it.live('off keeps every note as it was, without a suggestion and without asking a judge', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like' }), rulesJudge({ calls })])
      const { render, fly } = yield* storeRenderThenFly(kernel)

      assert.strictEqual(fly.supersedes, undefined, 'with the advice off the new note carries no suggestion at all')
      assert.strictEqual(yield* judgeCalls(calls), 0, 'off asks no judge')

      const listed = yield* listAll(kernel)
      assert.deepStrictEqual(
        listed.map(note => note.id),
        [fly.id, render.id],
        'both notes are still there, newest first',
      )
      assert.strictEqual(byId(listed, fly.id).supersedes, undefined, 'the stored column is empty, so no read invents a suggestion')
    }).pipe(Effect.provide(database)),
  )

  it.live('decide records the hit the judge called a replacement and deletes nothing', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', supersedeAdvice: 'decide' }), rulesJudge({ calls })])
      const { render, fly } = yield* storeRenderThenFly(kernel)

      assert.deepStrictEqual(fly.supersedes, [render.id], 'the new note answers with the older note it replaces')
      assert.strictEqual(yield* judgeCalls(calls), 1, 'one question per candidate hit')

      const listed = yield* listAll(kernel)
      assert.deepStrictEqual(listed.map(note => note.id).sort(), [render.id, fly.id].sort(), 'the advice removes nothing: a person removes the old note')
      assert.deepStrictEqual(byId(listed, fly.id).supersedes, [render.id], 'memory.list reads the suggestion back from the column')

      const hits = yield* kernel.invoke(memorySearch, { query: 'deploys release bot' })
      assert.deepStrictEqual(
        byId(
          hits.map(hit => hit.note),
          fly.id,
        ).supersedes,
        [render.id],
        'memory.search shows the suggestion too',
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('a hit the judge does not call a replacement leaves the note without a suggestion', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', supersedeAdvice: 'decide' }), rulesJudge({ calls })])
      const unrelated = yield* addNote(kernel, {
        scope: 'project',
        kind: 'reference',
        text: 'Deploys go through the release bot; its token lives in the deploy profile.',
      })

      const note = yield* addNote(kernel, {
        scope: 'project',
        kind: 'project',
        text: 'Deploys use Fly; the release bot pushes to it after green.',
      })

      assert.strictEqual(yield* judgeCalls(calls), 1, 'the older note was a candidate, so it was asked about')
      assert.strictEqual(note.supersedes, undefined, 'a failed verdict suggests nothing')
      const listed = yield* listAll(kernel)
      assert.deepStrictEqual(listed.map(stored => stored.id).sort(), [unrelated.id, note.id].sort(), 'both notes stay')
    }).pipe(Effect.provide(database)),
  )

  it.live('asks about the three closest hits only and never about the note itself', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', supersedeAdvice: 'decide' }), rulesJudge({ calls })])
      const older = yield* Effect.forEach(
        Array.from({ length: 5 }, (_, index) => index),
        index =>
          addNote(kernel, {
            scope: 'project',
            kind: 'project',
            text: `Render note ${index}: deploys use Render and the release bot pushes to it after green.`,
          }),
      )

      const before = yield* judgeCalls(calls)
      const note = yield* addNote(kernel, {
        scope: 'project',
        kind: 'feedback',
        text: 'Deploys use Fly, not Render: the release bot pushes to Fly after green.',
      })

      assert.strictEqual((yield* judgeCalls(calls)) - before, 3, 'the advice is bounded to the three closest hits')
      assert.strictEqual(note.supersedes?.length, 3, 'every hit the judge named becomes one suggestion')
      assert.notInclude(note.supersedes ?? [], note.id, 'the note just stored is never its own replacement')
      for (const id of note.supersedes ?? []) {
        assert.include(
          older.map(stored => stored.id),
          id,
          'each suggestion points at an older note',
        )
      }
    }).pipe(Effect.provide(database)),
  )

  it.live('an abstaining judge leaves the note stored without a suggestion', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', supersedeAdvice: 'decide' }), rulesJudge({ calls, abstains: true })])
      const { render, fly } = yield* storeRenderThenFly(kernel)

      assert.strictEqual(fly.supersedes, undefined, 'an answer outside pass or fail is not a replacement')
      assert.deepStrictEqual((yield* listAll(kernel)).map(note => note.id).sort(), [render.id, fly.id].sort())
    }).pipe(Effect.provide(database)),
  )

  it.live('without a decide.ask implementation the note is still saved and nothing is suggested', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', supersedeAdvice: 'decide' })])
      const { render, fly } = yield* storeRenderThenFly(kernel)

      assert.strictEqual(fly.supersedes, undefined, 'a missing judge suggests nothing')
      assert.deepStrictEqual((yield* listAll(kernel)).map(note => note.id).sort(), [render.id, fly.id].sort(), 'the note is saved as before')
    }).pipe(Effect.provide(database)),
  )

  it.live('the suggestion is advisory: forgetting the old note is the person’s own call', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', supersedeAdvice: 'decide' }), rulesJudge({ calls })])
      const { render, fly } = yield* storeRenderThenFly(kernel)

      yield* kernel.invokeEncoded('memory.forget', { id: render.id, confirm: true })
      const listed = yield* listAll(kernel)
      assert.deepStrictEqual(
        listed.map(note => note.id),
        [fly.id],
        'only the explicit forget removed the older note',
      )
      assert.deepStrictEqual(byId(listed, fly.id).supersedes, [render.id], 'the suggestion names the note a person removed')
    }).pipe(Effect.provide(database)),
  )
})
