import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import type { ModelRequest, ScriptedStep } from '@maocode/models'
import { ConfigProvider, Effect, FileSystem, Path } from 'effect'
import { loadScriptedTurns } from '../src/scripted.ts'

const load = (turns: ReadonlyArray<object>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-scripted-' })
    const file = path.join(directory, 'turns.json')
    yield* fs.writeFileString(file, JSON.stringify(turns))
    return yield* loadScriptedTurns.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ MAOCODE_SCRIPTED_MODEL: file }))))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const ask = (first: string): ModelRequest => ({ model: 'scripted/default', messages: [{ role: 'user', content: first }] })

/** Plays the call at `index` the way the scripted provider does: the step at the call's position, applied to the request. */
const play = (steps: ReadonlyArray<ScriptedStep> | undefined, index: number, request: ModelRequest) => {
  const step = steps?.[index]
  return typeof step === 'function' ? step(request) : step
}

describe('MAOCODE_SCRIPTED_MODEL', () => {
  it.effect('turns with `match` answer their own conversation whatever order the calls interleave in', () =>
    Effect.gen(function* () {
      const steps = yield* load([
        { match: 'coordinate', text: ['c1'] },
        { match: 'coordinate', text: ['c2'] },
        { match: 'haiku', text: ['h1'] },
      ])
      // The subagent's call arrives between the coordinator's two: a flat script would hand it `c2`.
      assert.deepStrictEqual(play(steps, 0, ask('coordinate the work'))?.text, ['c1'])
      assert.deepStrictEqual(play(steps, 1, ask('write a haiku'))?.text, ['h1'])
      assert.deepStrictEqual(play(steps, 2, ask('coordinate the work'))?.text, ['c2'])
    }),
  )

  it.effect('without `match` the script stays a flat queue; a bad pattern is refused with a hint', () =>
    Effect.gen(function* () {
      const flat = yield* load([{ text: ['one'] }, { text: ['two'] }])
      assert.deepStrictEqual(play(flat, 1, ask('anything'))?.text, ['two'])
      const bad = yield* Effect.flip(load([{ match: '(', text: ['x'] }]))
      assert.include(bad.message, 'is not a regular expression')
    }),
  )
})
