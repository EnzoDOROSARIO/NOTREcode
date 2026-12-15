import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { loadTaskFiles, scaffoldOf } from '../src/task-files.ts'

const evalsDirectory = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'evals-files-' })
    for (const [file, content] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), content)
    }

    return root
  })

const load = (directories: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    return yield* loadTaskFiles({ fs: yield* FileSystem.FileSystem, path: yield* Path.Path, directories })
  })

describe('eval task files', () => {
  it.effect('reads <name>.eval.json as task <name>, inlines its fixture directory, joins prompt lines and hashes the result', () =>
    Effect.gen(function* () {
      const root = yield* evalsDirectory({
        'fix-bug.eval.json': JSON.stringify({
          title: 'Fix the bug',
          prompt: ['The test fails.', 'Fix the code, not the test.'],
          fixture: 'fixtures/fix-bug',
          files: { 'NOTES.md': 'from the file\n' },
          scorers: [{ type: 'command', run: 'node --test' }],
          tokenGuess: { input: 1000, output: 100 },
        }),
        'fixtures/fix-bug/src/sum.js': 'export const sum = (a, b) => a - b\n',
        'fixtures/fix-bug/NOTES.md': 'from the fixture\n',
        'README.md': 'not a task',
      })
      const loaded = yield* load([root])
      assert.deepStrictEqual(loaded.skipped, [])
      const entry = loaded.tasks[0]
      assert.strictEqual(entry?.task.id, 'fix-bug')
      assert.strictEqual(entry?.task.prompt, 'The test fails.\nFix the code, not the test.')
      assert.deepStrictEqual(entry?.task.files, { 'NOTES.md': 'from the file\n', 'src/sum.js': 'export const sum = (a, b) => a - b\n' })
      assert.match(entry?.hash ?? '', /^[0-9a-f]{64}$/)
      assert.include(entry?.source ?? '', 'fix-bug.eval.json')

      const again = yield* load([root])
      assert.strictEqual(again.tasks[0]?.hash, entry?.hash, 'the hash is the content, stable across loads')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('skips an invalid file or a fixture outside its directory with the reason, and a later directory overrides an id', () =>
    Effect.gen(function* () {
      const home = yield* evalsDirectory({
        'broken.eval.json': '{"title": "no scorers"}',
        'escape.eval.json': JSON.stringify({
          title: 'Escape',
          prompt: 'x',
          fixture: '../outside',
          scorers: [{ type: 'command', run: 'true' }],
          tokenGuess: { input: 1, output: 1 },
        }),
        'shared.eval.json': JSON.stringify({ title: 'Home', prompt: 'x', scorers: [{ type: 'command', run: 'true' }], tokenGuess: { input: 1, output: 1 } }),
      })
      const project = yield* evalsDirectory({
        'shared.eval.json': JSON.stringify({ title: 'Project', prompt: 'x', scorers: [{ type: 'command', run: 'true' }], tokenGuess: { input: 1, output: 1 } }),
      })
      const loaded = yield* load([home, project, `${project}/missing`])
      assert.deepStrictEqual(
        loaded.tasks.map(entry => [entry.task.id, entry.task.title]),
        [['shared', 'Project']],
      )
      assert.deepStrictEqual(
        loaded.skipped.map(skip => skip.file.split('/').at(-1)),
        ['broken.eval.json', 'escape.eval.json'],
      )
      assert.include(loaded.skipped[0]?.reason ?? '', 'Missing key')
      assert.include(loaded.skipped[1]?.reason ?? '', 'fixture')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('the scaffold `evals new` writes loads as a valid task', () =>
    Effect.gen(function* () {
      const root = yield* evalsDirectory({ 'my-task.eval.json': scaffoldOf('my-task') })
      const loaded = yield* load([root])
      assert.deepStrictEqual(loaded.skipped, [])
      assert.strictEqual(loaded.tasks[0]?.task.id, 'my-task')
      assert.isAbove(loaded.tasks[0]?.task.script?.length ?? 0, 0, 'it carries a script, so it runs dry at once')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
