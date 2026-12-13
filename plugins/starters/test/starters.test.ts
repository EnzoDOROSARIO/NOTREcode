import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { startersList, StartersProjectNotFound } from '../src/contracts.ts'
import { deriveStarters } from '../src/derive.ts'
import { type ProjectFacts, readFacts } from '../src/facts.ts'
import { startersPlugin } from '../src/plugin.ts'

/** The facts a Node project with a README, a test script, one open TODO and test files produces. */
const facts = (overrides: Partial<ProjectFacts> = {}): ProjectFacts => ({
  name: 'widget',
  packageManager: 'pnpm',
  readme: { path: 'README.md', title: 'Widget' },
  scripts: [
    { name: 'test', command: 'vitest run' },
    { name: 'typecheck', command: 'tsc --noEmit' },
  ],
  testScript: 'test',
  testFiles: 2,
  todos: [{ path: 'src/queue.ts', line: 41, text: 'queue drains twice on restart' }],
  unreadable: 0,
  ...overrides,
})

/** A project on disk: a README, a manifest with scripts, a lockfile, a TODO in source and one test file. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-starters-' })
  yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
  yield* fs.makeDirectory(path.join(root, 'node_modules', 'left-pad'), { recursive: true })
  yield* fs.makeDirectory(path.join(root, 'dist'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'README.md'), '# Widget\n\nA widget.\n')
  yield* fs.writeFileString(path.join(root, 'package.json'), JSON.stringify({ name: 'widget', scripts: { test: 'vitest run', typecheck: 'tsc --noEmit' } }))
  yield* fs.writeFileString(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
  yield* fs.writeFileString(path.join(root, 'src', 'queue.ts'), 'export const drain = 1\n// TODO: queue drains twice on restart\n')
  yield* fs.writeFileString(path.join(root, 'src', 'queue.test.ts'), 'test("drains", () => {})\n')
  // A TODO under a dependency and one in generated output must never name a task.
  yield* fs.writeFileString(path.join(root, 'node_modules', 'left-pad', 'index.js'), '// TODO: never a task\n')
  yield* fs.writeFileString(path.join(root, 'dist', 'bundle.js'), '// TODO: never a task either\n')

  return { fs, path, root }
})

/** The test's real filesystem and a scoped temporary directory, through one layer per test. */
const session = <A, E>(use: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) => use.pipe(Effect.provide(NodeServices.layer))

describe('the starter tasks of a project', () => {
  it('ranks a readiness task above a TODO, a TODO above an introduction, and answers exactly three', () => {
    const tasks = deriveStarters(facts())
    assert.deepStrictEqual(
      tasks.map(task => task.source),
      ['tests', 'todos', 'readme'],
    )
    assert.deepStrictEqual(
      tasks.map(task => task.id),
      ['run-tests', 'todo-src/queue.ts:41', 'explain-project'],
    )
    assert.match(tasks[0]?.prompt ?? '', /pnpm run test/u)
    assert.match(tasks[1]?.prompt ?? '', /src\/queue\.ts:41/u)
    assert.match(tasks[2]?.prompt ?? '', /README\.md/u)
    // Picking a task writes a prompt: it must read as a first message and fit a composer.
    for (const task of tasks) {
      assert.isAtMost(task.title.length, 80)
      assert.isAtMost(task.prompt.length, 1_200)
      assert.isAbove(task.prompt.trim().length, 0)
    }
  })

  it('fills three tasks from any project, never a duplicate and never a fourth', () => {
    const bare = deriveStarters(facts({ readme: null, scripts: [], testScript: null, testFiles: 0, todos: [] }))
    assert.strictEqual(bare.length, 3)
    assert.deepStrictEqual(
      bare.map(task => task.source),
      ['project', 'project', 'project'],
    )
    assert.strictEqual(new Set(bare.map(task => task.id)).size, 3)

    // Tests and a verify script but no README or TODO: the tests lead, then the script, then a project-wide task.
    const scripted = deriveStarters(facts({ readme: null, todos: [] }))
    assert.deepStrictEqual(
      scripted.map(task => task.source),
      ['tests', 'scripts', 'project'],
    )
    assert.match(scripted[1]?.prompt ?? '', /pnpm run typecheck/u)

    // A project with test files but no test script still gets a task about its tests.
    const unscripted = deriveStarters(facts({ readme: null, scripts: [], testScript: null, todos: [] }))
    assert.deepStrictEqual(
      unscripted.map(task => task.id),
      ['add-a-test', 'map-the-project', 'fix-one-bug'],
    )
  })

  it.live('reads the project within its bounds: the lockfile names the package manager, dependencies and output never name a task', () =>
    session(
      Effect.gen(function* () {
        const fixture = yield* project
        const read = yield* readFacts({ fs: fixture.fs, path: fixture.path, root: fixture.root })
        assert.strictEqual(read.name, 'widget')
        assert.strictEqual(read.packageManager, 'pnpm')
        assert.deepStrictEqual(read.readme, { path: 'README.md', title: 'Widget' })
        assert.strictEqual(read.testScript, 'test')
        assert.strictEqual(read.testFiles, 1)
        assert.deepStrictEqual(read.todos, [{ path: 'src/queue.ts', line: 2, text: 'queue drains twice on restart' }])
        assert.strictEqual(read.unreadable, 0)
        // The whole derivation over the real project: the same three rows the empty page draws.
        assert.deepStrictEqual(
          deriveStarters(read).map(task => task.id),
          ['run-tests', 'todo-src/queue.ts:2', 'explain-project'],
        )
      }),
    ),
  )

  it.live('does not derive tasks from symlinks outside the project', () =>
    session(
      Effect.gen(function* () {
        const fixture = yield* project
        const outside = yield* fixture.fs.makeTempDirectoryScoped({ prefix: 'starters-outside-' })
        yield* fixture.fs.writeFileString(fixture.path.join(outside, 'secret.ts'), '// TODO: outside secret\n')
        yield* fixture.fs.symlink(outside, fixture.path.join(fixture.root, 'external'))
        const read = yield* readFacts({ fs: fixture.fs, path: fixture.path, root: fixture.root })
        assert.isFalse(read.todos.some(todo => todo.text.includes('outside secret')))
      }),
    ),
  )

  it.live('refuses a project that is not a directory instead of answering an empty list', () =>
    session(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-starters-missing-' })
        const failure = yield* Effect.result(readFacts({ fs, path, root: path.join(root, 'gone') }))
        assert.strictEqual(failure._tag, 'Failure')
        if (failure._tag === 'Failure') {
          assert.instanceOf(failure.failure, StartersProjectNotFound)
          assert.include(failure.failure.hint, '--project')
        }
      }),
    ),
  )

  it.live('answers three tasks for the installation project, and nothing without one', () =>
    session(
      Effect.gen(function* () {
        const fixture = yield* project
        const kernel = yield* makeKernel([startersPlugin({ project: Effect.succeed(fixture.root) })])
        const answer = yield* kernel.invoke(startersList, {})
        assert.strictEqual(answer.project, fixture.root)
        assert.deepStrictEqual(
          answer.tasks.map(task => task.source),
          ['tests', 'todos', 'readme'],
        )

        const projectless = yield* makeKernel([startersPlugin({ project: Effect.succeed(null) })])
        assert.deepStrictEqual(yield* projectless.invoke(startersList, {}), { project: null, tasks: [], unreadable: 0 })
      }),
    ),
  )
})
