import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

const source = new URL('../src/', import.meta.url)

/** The relative specifiers a file imports or re-exports statically; a dynamic `import()` is not one of them. */
const staticImports = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(/(?:^|\n)\s*(?:import|export)[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/gu)].flatMap(match =>
    [match[1] ?? match[2]].flatMap(specifier => (specifier === undefined || !specifier.startsWith('.') ? [] : [specifier])),
  )

/**
 * The REPL's `--resume` picker (`thread-picker.ts`) is a screen, not part of a plain boot: importing it statically put
 * its module in every `notre` REPL start, for a picker only `-r` with no id opens. The graph below is the static imports of
 * `repl-loop.ts`, walked to the leaves, so a module that reaches the picker statically — however deep — is caught.
 */
describe('the REPL’s module graph', () => {
  it.effect('a plain REPL boot reaches the resume picker only through a dynamic import', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* path.fromFileUrl(source)
      const read = (file: string) => fs.readFileString(path.join(directory, file))

      const reached = new Set<string>()
      const pending = ['repl-loop.ts']
      while (pending.length > 0) {
        const file = pending.pop()
        if (file === undefined || reached.has(file)) continue
        reached.add(file)
        for (const specifier of staticImports(yield* read(file))) pending.push(path.normalize(path.join(path.dirname(file), specifier)))
      }

      assert.includeMembers([...reached], ['line-editor.ts', 'mentions.ts'], 'the walk reaches the loop’s imports, so an empty graph is not a pass')
      assert.notInclude([...reached], 'thread-picker.ts', 'a static edge would load the picker on every REPL boot')
      const loop = yield* read('repl-loop.ts')
      assert.notMatch(loop, /from\s*'\.\/thread-picker\.ts'/u, 'no static import names the picker')
      assert.include(loop, "import('./thread-picker.ts')", 'the picker is imported where the picker opens')
      assert.isTrue(yield* fs.exists(path.join(directory, 'thread-picker.ts')), 'the module the dynamic import names exists')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
