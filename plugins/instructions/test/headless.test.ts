import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { instructionsList, instructionsResolve } from '../src/contracts.ts'
import { instructionsPlugin } from '../src/plugin.ts'

/** A kernel with nothing but the instructions plugin: no `FileSystem`, no `Path`, as on a Worker or a Durable Object. */
const headless = makeKernel([instructionsPlugin({ home: '/nonexistent-home', globalRoots: [] })])

describe('headless instructions', () => {
  it.live('boots and answers with no instruction files when the host has no filesystem', () =>
    Effect.gen(function* () {
      const kernel = yield* headless
      assert.include(
        (yield* kernel.generation).plugins.map(plugin => plugin.id),
        'instructions',
        (yield* kernel.generation).diagnostics.join('\n'),
      )
      // A FileSystem in the environment would let the plugin read this process's real files: the answer must not move.
      const cwd = '/tmp'
      const resolved = yield* kernel.invoke(instructionsResolve, { cwd, paths: [`${cwd}/x.ts`] })
      assert.deepStrictEqual(resolved, { workspaceRoot: cwd, documents: [] })
      const listed = yield* kernel.invoke(instructionsList, { cwd })
      assert.deepStrictEqual(listed, {
        workspaceRoot: cwd,
        entries: [],
        diagnostics: ['this host has no filesystem, so it reads no instruction files'],
      })
    }).pipe(Effect.scoped),
  )
})
