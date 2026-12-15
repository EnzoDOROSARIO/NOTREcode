import { assert, describe, it } from '@effect/vitest'
import { failedChecks, formatReport, runConformance, type SmokeCall } from '@notrecode/conformance'
import { Effect, type Path } from 'effect'
import { type LanguagePluginSpec, makeLanguageHost } from '../src/index.ts'
import { demo, exampleSpec, exists, noGrant, platform } from './harness.ts'

const hasPython = await Effect.runPromise(exists('/usr/bin/python3').pipe(Effect.provide(platform)))

const conforms = (spec: Effect.Effect<LanguagePluginSpec, never, Path.Path>, smoke: ReadonlyArray<SmokeCall>) =>
  Effect.gen(function* () {
    const host = yield* makeLanguageHost()
    const plugin = yield* host.describe(yield* spec)
    const report = yield* runConformance(plugin, { requires: [demo], smoke })

    assert.deepStrictEqual(failedChecks(report), [], formatReport(report))
    assert.isAbove(report.operations.length, 0)
    return report.checks.filter(check => check.status === 'pass').map(check => check.check)
  }).pipe(Effect.scoped, Effect.provide(platform))

const grant = { ...noGrant, operations: ['demo.name'] }

describe('the conformance suite passes on the shipped examples', () => {
  it.effect('Lua: lua-tags', () =>
    Effect.gen(function* () {
      const passed = yield* conforms(exampleSpec({ id: 'lua-tags', version: '1.0.0', kind: 'lua', directory: 'lua', entry: ['tags.lua'], grant }), [
        { operation: 'tags.normalize', input: { tags: ['A'] } },
        { operation: 'tags.owner', input: {} },
      ])
      assert.includeMembers(passed, ['contracts-serialize', 'exposure-classified', 'isolated-setup', 'hot-reload'])
    }),
  )

  it.effect('WASM: wasm-text', () =>
    Effect.gen(function* () {
      const passed = yield* conforms(exampleSpec({ id: 'wasm-text', version: '1.0.0', kind: 'wasm', directory: 'wasm', entry: ['text.wasm'], grant }), [
        { operation: 'text.shout', input: { text: 'a' } },
        { operation: 'wasm.whoami', input: {} },
      ])
      assert.includeMembers(passed, ['contracts-serialize', 'exposure-classified', 'isolated-setup', 'hot-reload'])
    }),
  )

  it.live.skipIf(!hasPython)(
    'Python: text-tools',
    () =>
      Effect.gen(function* () {
        const passed = yield* conforms(
          exampleSpec({ id: 'text-tools', version: '1.0.0', kind: 'stdio', directory: 'python', entry: ['python3', 'text_tools.py'], grant }),
          [
            { operation: 'text.wordcount', input: { text: 'a b' } },
            { operation: 'text.greet', input: {} },
          ],
        )
        assert.includeMembers(passed, ['contracts-serialize', 'errors-hint', 'exposure-classified', 'isolated-setup', 'hot-reload'])
      }),
    // describe + load + two reloads: four Python starts (~0.5 s each on this machine).
    15_000,
  )
})
