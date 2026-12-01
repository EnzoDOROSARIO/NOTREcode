import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { noGrant, outcomeOf, platform, serve } from './harness.ts'

/** A throwaway script beside the examples, so a test can probe the VM's sandbox. */
const scripted = (body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-lua-' })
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
})
