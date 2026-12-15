import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, FileSystem, Path } from 'effect'
import { instructionsList, instructionsResolve } from '../src/contracts.ts'
import { instructionsPlugin } from '../src/plugin.ts'
import { tree } from './fixtures.ts'

/** The services an effect needs, read from its type: `never` when the value is not an effect at all. */
type Requirements<E> = E extends Effect.Effect<unknown, unknown, infer R> ? R : never
/** `true` only when `E` needs every service in `R`: the compiler reads this line, no assertion runs it. */
type Needs<E, R> = [R] extends [E] ? true : false

/** A kernel with nothing but the instructions plugin, so the only services it asks for are that plugin's own. */
const headless = () => makeKernel([instructionsPlugin({ home: '/nonexistent-home', globalRoots: [] })])

// Compiles only while the plugin asks its host for the filesystem it reads: an erased requirement would load on a Worker
// or a Durable Object and silently answer that it found no instruction files.
const declaresItsFilesystem: Needs<Requirements<ReturnType<typeof headless>>, FileSystem.FileSystem | Path.Path> = true

describe('headless instructions', () => {
  it('asks the host for a FileSystem and a Path rather than answering that it has none', () => {
    assert.isTrue(declaresItsFilesystem)
  })

  it.effect('reads the instruction files through the FileSystem the host provides', () =>
    Effect.gen(function* () {
      const root = yield* tree({ '.git/HEAD': '', 'AGENTS.md': 'root instructions' })
      const kernel = yield* headless()
      const resolved = yield* kernel.invoke(instructionsResolve, { cwd: root, paths: [`${root}/x.ts`] })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['root instructions'],
      )
      const listed = yield* kernel.invoke(instructionsList, { cwd: root })
      assert.deepStrictEqual(
        listed.entries.map(entry => [entry.path.slice(root.length + 1), entry.status._tag]),
        [['AGENTS.md', 'Loaded']],
      )
      assert.deepStrictEqual(listed.diagnostics, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
