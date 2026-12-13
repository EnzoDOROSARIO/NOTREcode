import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { rolldown } from 'rolldown'

/**
 * The REPL draws its prompt before `@notrecode/runtime` loads: the static module graph of `commands/repl.ts` holds neither
 * the runtime's barrel nor `../runtime.ts`, so `notre` can answer a keystroke while the boot is still a chunk nobody parsed.
 * The loop's half (it starts the boot right after the first prompt, or before an initial prompt's first call) is proved in
 * `plugins/cli-repl/test/prompt-before-boot.test.ts`.
 */

/** The module list a real bundle of `entry` parses before it runs: its own chunk, then whatever it imports statically. */
const staticModules = (entry: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.acquireUseRelease(
    Effect.promise(() =>
      rolldown({
        input: entry,
        platform: 'node',
        logLevel: 'silent',
        // The same externals the shipped CLI build leaves out (`tooling/build-externals.ts`): native addons, not code.
        external: [/^bun:sqlite$/u, /^@number0\/iroh(?:-[a-z0-9-]+)?$/u],
      }),
    ),
    built => Effect.promise(() => built.generate({ format: 'esm', minify: true })),
    built => Effect.promise(() => built.close()),
  ).pipe(
    Effect.map(built => {
      const chunks = built.output.flatMap(file => (file.type === 'chunk' ? [file] : []))
      const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
      const loaded = new Map<string, (typeof chunks)[number]>()
      const pending = [chunks[0]?.fileName ?? '']
      while (pending.length > 0) {
        const name = pending.pop()
        if (name === undefined || loaded.has(name)) continue
        const chunk = byName.get(name)
        if (chunk === undefined) continue
        loaded.set(name, chunk)
        pending.push(...chunk.imports)
      }
      return [...loaded.values()].flatMap(chunk => Object.keys(chunk.modules))
    }),
  )

describe('the REPL prompt does not wait for the runtime', () => {
  it.effect(
    'commands/repl.ts statically imports neither @notrecode/runtime nor ../runtime.ts',
    () =>
      Effect.gen(function* () {
        const modules = yield* staticModules(`${import.meta.dirname}/../src/commands/repl.ts`)
        assert.isAbove(modules.length, 0, 'the REPL bundled no module')
        assert.deepStrictEqual(
          modules.filter(id => id.endsWith('/packages/runtime/src/index.ts')),
          [],
          'commands/repl.ts pulls the runtime barrel: import the runtime inside the boot, so the prompt is drawn before any of it is parsed',
        )
        assert.deepStrictEqual(
          modules.filter(id => id.endsWith('/apps/cli/src/runtime.ts')),
          [],
          'commands/repl.ts pulls ../runtime.ts: it is the boot’s import, not the loop’s',
        )
      }),
    60_000,
  )
})
