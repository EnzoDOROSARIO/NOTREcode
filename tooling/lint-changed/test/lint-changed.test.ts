import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../land/gates.ts'
import { addedWarnings, selectLintable } from '../main.ts'

/**
 * `node --run lint:changed` judges a change on the files it touched, through a real jj workspace and a real oxlint: an
 * error fails by name, a warning rule may keep what `@-` already held in those files and may not grow by one finding, a
 * deleted file is skipped, and an untouched workspace says there is nothing to lint. Real processes because the tool's
 * contract *is* three processes (`jj diff --name-only`, oxlint over what it printed, then oxlint over the same paths at
 * `@-`).
 */

const tool = new URL('../main.ts', import.meta.url).pathname

/**
 * One file holding span-name findings of `notrecode(effect-span-name-format)`, whose cap the scratch workspace sets to 1:
 * `LoadThing` breaks the `<subject> <verb>` spelling, so each statement here is one finding.
 */
const spanFile = (names: ReadonlyArray<string>) =>
  `import { Effect } from 'effect'\n\n${names.map((name, index) => `export const ${name} = Effect.succeed(${index + 1}).pipe(Effect.withSpan('${name}'))`).join('\n')}\n`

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
  // The tool reads the caps the linted workspace carries: the scratch one owns its caps, never the repository's live ones.
  yield* write('tooling/lint-ratchet/caps.json', `${JSON.stringify({ 'notrecode(effect-span-name-format)': 1 })}\n`)
  yield* jj(['describe', '-m', 'caps'])
  yield* jj(['new'])

  return {
    root,
    jj,
    write,
    run: (...args: ReadonlyArray<string>) => Gates.runCommand({ command: 'node', args: [tool, ...args], cwd: root, env, timeout: '90 seconds' }),
  }
})

it('keeps the files oxlint reads and drops the rest, in the order jj printed them', () => {
  expect(
    selectLintable(['packages/x/src/a.ts', 'README.md', 'apps/web/src/b.tsx', 'caps.json', 'tooling/c.mts', 'ui/d.jsx', 'tooling/e.mjs', 'logo.png']),
  ).toEqual(['packages/x/src/a.ts', 'apps/web/src/b.tsx', 'tooling/c.mts', 'ui/d.jsx', 'tooling/e.mjs'])
})

it('judges a rule on the findings a change adds, not on a count that fits under the whole-repo cap', () => {
  expect(addedWarnings({ now: { 'notrecode(effect-span-name-format)': 1 }, before: {} })).toEqual([
    { rule: 'notrecode(effect-span-name-format)', count: 1, before: 0 },
  ])
  // The same finding it inherited: the rule may keep it, and one it removed is not a regression.
  expect(addedWarnings({ now: { 'notrecode(effect-span-name-format)': 1 }, before: { 'notrecode(effect-span-name-format)': 1 } })).toEqual([])
  expect(addedWarnings({ now: {}, before: { 'notrecode(effect-span-name-format)': 2 } })).toEqual([])
})

it.live(
  'fails on an error in a changed file and names its line',
  () =>
    Effect.gen(function* () {
      const { write, run } = yield* scratch
      yield* write('packages/x/src/untyped.ts', uncappedError)
      const result = yield* run()
      expect(result.stderr).toContain('error eslint(no-unused-vars) packages/x/src/untyped.ts:2')
      expect(result.stderr).not.toContain('new warning')
      expect(result.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)

it.live(
  'fails when a change adds one warning to a rule that sits at its cap',
  () =>
    Effect.gen(function* () {
      const { write, run } = yield* scratch
      // One finding of a rule capped at 1: the changed file alone fits under the repository-wide cap, so only the parent
      // baseline says the change added it.
      yield* write('packages/x/src/span.ts', spanFile(['LoadThing']))
      const result = yield* run()
      expect(result.stderr).toContain('new warning: notrecode(effect-span-name-format) 1 in the changed files (0 at the parent, cap 1)')
      expect(result.stderr).toContain('packages/x/src/span.ts:3')
      expect(result.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)

it.live(
  'keeps a warning the change inherited and a removal quiet, because the parent revision holds the same findings',
  () =>
    Effect.gen(function* () {
      const { jj, write, run } = yield* scratch
      yield* write('packages/x/src/span.ts', spanFile(['LoadThing', 'SaveThing']))
      yield* jj(['describe', '-m', 'base'])
      yield* jj(['new'])
      // Only the second finding goes away: the file still holds one, and the change added none.
      yield* write('packages/x/src/span.ts', spanFile(['LoadThing']))
      const result = yield* run()
      expect(result.stderr).not.toContain('new warning')
      expect(result.stdout).toContain('0 errors, 1 warning(s) and none of them new')
      expect(result.code).toBe(0)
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

it.live(
  '--base reads a committed change under an empty `@`, judged against that base',
  () =>
    Effect.gen(function* () {
      const { jj, write, run } = yield* scratch
      const base = yield* jj(['log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
      yield* write('packages/x/src/untyped.ts', uncappedError)
      yield* jj(['commit', '-m', 'work'])
      const alone = yield* run()
      expect(alone.stdout).toContain('no changed files to lint')
      expect(alone.code).toBe(0)
      const stacked = yield* run('--base', base)
      expect(stacked.stderr).toContain('error eslint(no-unused-vars) packages/x/src/untyped.ts:2')
      expect(stacked.code).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
)
