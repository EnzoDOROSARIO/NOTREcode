import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { noGrant, outcomeOf, platform, serve } from './harness.ts'

/** A throwaway script beside the examples, so a test can probe the VM's sandbox. */
const scripted = (body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lua-' })
    yield* fs.writeFileString(path.join(root, 'probe.lua'), body)

    return { id: 'probe', version: '1.0.0', kind: 'lua' as const, root, entry: ['probe.lua'], grant: noGrant }
  })

const probeScript = (error: string, run: string) => `
return {
  protocol = 1,
  plugin = { id = 'probe', version = '1.0.0' },
  operations = { { id = 'probe.run', kind = 'query', description = 'Runs the probe.', input = { type = 'object', properties = {} }, output = { type = 'string' }, error = ${error}, expose = { internal = 'a test probe' } } },
  contributions = { { name = 'run', operation = 'probe.run', phase = 'impl', run = function() ${run} end } },
}`

const choicesError = `{ type = 'object', properties = { choices = { type = 'array', items = { type = 'string' } } }, required = { 'choices' } }`

describe('Lua typed errors (wasmoon)', () => {
  it.effect('nil, { choices = {} } fails with the typed error carrying an empty list', () =>
    Effect.gen(function* () {
      const spec = yield* scripted(probeScript(choicesError, `return nil, { choices = {} }`))
      const { kernel } = yield* serve(spec)
      const outcome = outcomeOf(yield* Effect.exit(kernel.invokeEncoded('probe.run', {})))
      assert.strictEqual(outcome._tag, 'Failure')
      assert.deepStrictEqual(outcome._tag === 'Failure' ? outcome.error : undefined, { choices: [] })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('an object that already decodes stays an object; a wrong list is still a fault', () =>
    Effect.gen(function* () {
      const details = `{ type = 'object', properties = { details = { type = 'object' } } }`
      const keepsObject = yield* scripted(probeScript(details, `return nil, { details = {} }`))
      const served = yield* serve(keepsObject)
      const kept = outcomeOf(yield* Effect.exit(served.kernel.invokeEncoded('probe.run', {})))
      assert.strictEqual(kept._tag, 'Failure')
      assert.deepStrictEqual(kept._tag === 'Failure' ? kept.error : undefined, { details: {} })

      const wrong = yield* scripted(probeScript(choicesError, `return nil, { choices = { 1 } }`))
      const other = yield* serve(wrong)
      const faulted = outcomeOf(yield* Effect.exit(other.kernel.invokeEncoded('probe.run', {})))
      assert.strictEqual(faulted._tag, 'Defect')
      assert.include(faulted._tag === 'Defect' ? faulted.message : '', 'it failed with an error its contract rejects')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
