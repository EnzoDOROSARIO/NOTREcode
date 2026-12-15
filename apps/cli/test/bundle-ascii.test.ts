import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { rolldown } from 'rolldown'
import { cliMinify } from '../build-options.ts'

/**
 * A bundle is read as source text, not as bytecode: V8 keeps every loaded module's source string on the heap for as
 * long as the module lives, and a source holding one non-ASCII character (`›` in the REPL's prompt, `·` in a table, `…`
 * in a hint) is a UTF-16 string, so that whole module costs two bytes per character for the life of the process. This
 * checks the option the shipped build uses, on the module the REPL loads first, so a prompt string that regresses it
 * fails here instead of silently doubling a chunk.
 *
 * A tagged template is the one place string escapes cannot reach: `String.raw` keeps its quasis' raw bytes, so a module
 * using one would stay non-ASCII until the template itself is ASCII. `apps/cli/src` has none; add one and this test says
 * which file.
 */
const nonAscii = /[^\p{ASCII}]/u

/** Enough context around the offending character to name the string without printing a whole chunk. */
const around = (code: string, index: number) => JSON.stringify(code.slice(Math.max(0, index - 24), index + 24))

const bundle = (entry: string) =>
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
    built => Effect.promise(() => built.generate({ format: 'esm', minify: cliMinify })),
    built => Effect.promise(() => built.close()),
  )

describe('the shipped bundle’s source text', () => {
  it.effect(
    'holds no non-ASCII character, so V8 keeps each module’s source as UTF-8',
    () =>
      Effect.gen(function* () {
        const built = yield* bundle(new URL(import.meta.resolve('@notrecode/cli-repl/loop')).pathname)
        const chunks = built.output.flatMap(file => (file.type === 'chunk' ? [file] : []))
        assert.isAbove(chunks.length, 0, 'the bundle emitted no chunk, so this check read nothing')
        const offenders = chunks
          .filter(chunk => nonAscii.test(chunk.code))
          .map(chunk => `${chunk.fileName}: ${around(chunk.code, chunk.code.search(nonAscii))}`)
        assert.deepStrictEqual(
          offenders.slice(0, 8),
          [],
          `${offenders.length} of ${chunks.length} chunks hold a non-ASCII character, and V8 then keeps that module's source as UTF-16 (two bytes per character) for the life of the process: set the ASCII-only codegen in \`apps/cli/build-options.ts\`, or make the quoted text ASCII`,
        )
      }),
    // One rolldown build of the REPL's graph.
    60_000,
  )
})
