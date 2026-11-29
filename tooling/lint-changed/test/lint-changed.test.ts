import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../land/gates.ts'
import { selectLintable } from '../main.ts'

/**
 * `node tooling/lint-changed/main.ts` judges a change on the files it touched, through a real jj workspace and a real
 * oxlint: a warning rule within its cap stays quiet, an error fails by name, a rule above its cap says so, a deleted file
 * is skipped, and an untouched workspace says there is nothing to lint. Real processes because the tool's contract *is*
 * two processes (`jj diff --name-only`, then oxlint over what it printed).
 */

const tool = new URL('../main.ts', import.meta.url).pathname

/** One finding of `maocode(no-deeply-nested-ternary)`, whose cap is above 1: a changed file may hold it and pass. */
const cappedFinding = "export const label = (state: string) => (state === 'a' ? 'A' : state === 'b' ? 'B' : state === 'c' ? 'C' : 'other')\n"

/** An uncapped error (`no-unused-vars`, severity `error`): the tool must name the file and line it is on. */
const uncappedError = 'export const read = (text: string) => {\n  const unused = 1\n  return text\n}\n'

/** A scratch jj workspace, its `jj` helper and the tool run inside it. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  // jj reads `JJ_CONFIG` in place of the user's own files: a scratch workspace never needs this machine's identity.
  const config = path.join(root, 'jj-config.toml')
  yield* fs.writeFileString(config, 'user.name = "Lint Changed"\nuser.email = "lint-changed@example.invalid"\n')
  const env = { JJ_CONFIG: config }
  const jj = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const result = yield* Gates.runCommand({ command: 'jj', args, cwd: root, env, timeout: '20 seconds' })
      expect(result.code, result.stderr).toBe(0)
      return result.stdout.trim()
    })
  const write = (relative: string, contents: string) =>
    Effect.gen(function* () {
      const target = path.join(root, relative)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, contents)
    })
  yield* jj(['git', 'init'])
  return {
    root,
    jj,
    write,
    run: () => Gates.runCommand({ command: 'node', args: [tool], cwd: root, env, timeout: '90 seconds' }),
  }
})

it('keeps the files oxlint reads and drops the rest, in the order jj printed them', () => {
  expect(
    selectLintable(['packages/x/src/a.ts', 'README.md', 'apps/web/src/b.tsx', 'caps.json', 'tooling/c.mts', 'ui/d.jsx', 'tooling/e.mjs', 'logo.png']),
  ).toEqual(['packages/x/src/a.ts', 'apps/web/src/b.tsx', 'tooling/c.mts', 'ui/d.jsx', 'tooling/e.mjs'])
})

it.live(
  'fails on an error in a changed file and names its line, while a capped warning stays quiet',
  () =>
    Effect.gen(function* () {
      const { write, run } = yield* scratch
      yield* write('packages/x/src/ternary.ts', cappedFinding)
      yield* write('packages/x/src/untyped.ts', uncappedError)
      const result = yield* run()
      expect(result.stderr).toContain('error eslint(no-unused-vars) packages/x/src/untyped.ts:2')
      expect(result.stderr).not.toContain('over cap')
      expect(result.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)

it.live(
  'fails when a changed file puts a capped warning rule above its cap',
  () =>
    Effect.gen(function* () {
      const { write, run } = yield* scratch
      // Two findings of a rule whose cap is 1: the changed files alone are above it, with no repository-wide slack to hide it.
      yield* write(
        'packages/x/src/span.ts',
        "import { Effect } from 'effect'\n\nexport const first = Effect.succeed(1).pipe(Effect.withSpan('LoadThing'))\nexport const second = Effect.succeed(2).pipe(Effect.withSpan('SaveThing'))\n",
      )
      const result = yield* run()
      expect(result.stderr).toContain('over cap: maocode(effect-span-name-format) 2 > 1')
      expect(result.stderr).toContain('packages/x/src/span.ts:3')
      expect(result.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)

it.live(
  'skips a file the change deleted instead of handing it to oxlint',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, jj, write, run } = yield* scratch
      yield* write('packages/x/src/gone.ts', uncappedError)
      yield* jj(['describe', '-m', 'base'])
      yield* jj(['new'])
      yield* fs.remove(path.join(root, 'packages/x/src/gone.ts'))
      const result = yield* run()
      expect(result.stdout).toContain('no changed files')
      expect(result.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)

it.live(
  'says there is nothing to lint when the workspace has no change, and exits 0',
  () =>
    Effect.gen(function* () {
      const { run } = yield* scratch
      const result = yield* run()
      expect(result.stdout).toContain('no changed files')
      expect(result.code).toBe(0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)
