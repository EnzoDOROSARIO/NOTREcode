import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { workspacesRemove } from '../src/contracts.ts'
import { makeGit } from '../src/git.ts'
import { Ignored } from '../src/ignored-files.ts'
import { makeJj } from '../src/jj.ts'
import { makeStore } from '../src/store.ts'
import { jjEnvironment, services, workspaceKernel } from './harness.ts'

// "Save files" copied a folder's files out and the folder stayed blocked with "save them first", for good.
const files = ['.tmp/shot.png', '.tmp/page.html', '.tmp/report.md', 'build/council.html']

const writeAll = (folder: string, contents: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* Effect.forEach(Object.entries(contents), ([file, text]) =>
      fs.makeDirectory(path.join(folder, path.dirname(file)), { recursive: true }).pipe(Effect.andThen(fs.writeFileString(path.join(folder, file), text))),
    )
  })

describe('a file that was saved before its folder is removed', () => {
  it.live('lets a folder that lost its checkout go once every file has the same bytes in the save, and keeps the save', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-saved-files-' })
      const home = path.join(base, 'home')
      const folder = path.join(base, 'thread-t1')
      const save = path.join(home, 'leftovers', 'rescued', 't1-1700000000000')
      const contents = Object.fromEntries(files.map(file => [file, `${file} as saved`]))
      yield* writeAll(folder, contents)
      yield* writeAll(save, contents)
      const kernel = yield* workspaceKernel({ home })
      const store = makeStore(yield* SqlClient.SqlClient)
      yield* store.insert({ thread: 't1', project: path.join(base, 'gone'), name: 'thread-t1', path: folder, base: 'main', vcs: 'jj', createdAt: 1, repos: [] })
      const remove = kernel
        .invoke(workspacesRemove, { thread: 't1', confirm: true, force: true })
        .pipe(withInvocation({ participant: { id: 'test-person', kind: 'human' }, scope: {}, correlationId: 'click' }))

      // Edited after the save, at the same length: the save no longer holds it.
      yield* fs.writeFileString(path.join(folder, '.tmp/report.md'), '.tmp/report.md as edits')
      const refused = JSON.stringify(yield* Effect.exit(remove))
      assert.include(refused, 'WorkspaceHasIgnoredFiles')
      assert.include(refused, '.tmp/report.md')
      assert.notInclude(refused, 'page.html')
      for (const file of files) assert.isTrue(yield* fs.exists(path.join(folder, file)), `${file} is gone`)

      yield* fs.writeFileString(path.join(folder, '.tmp/report.md'), '.tmp/report.md as saved')
      yield* remove
      assert.isFalse(yield* fs.exists(folder))
      for (const file of files) assert.strictEqual(yield* fs.readFileString(path.join(save, file)), `${file} as saved`)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('keeps the folder when the save itself was changed or removed before the press on Delete', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-saved-touched-' })
      const home = path.join(base, 'home')
      const folder = path.join(base, 'thread-t2')
      const save = path.join(home, 'leftovers', 'rescued', 't2-1700000000000')
      const contents = Object.fromEntries(files.map(file => [file, `${file} as saved`]))
      yield* writeAll(folder, contents)
      yield* writeAll(save, contents)
      const kernel = yield* workspaceKernel({ home })
      const store = makeStore(yield* SqlClient.SqlClient)
      const workspace = {
        thread: 't2',
        project: path.join(base, 'gone'),
        name: 'thread-t2',
        path: folder,
        base: 'main',
        vcs: 'jj',
        createdAt: 1,
        repos: [],
      } as const
      yield* store.insert(workspace)
      const jj = yield* makeJj({ environment: jjEnvironment })
      const git = yield* makeGit({})
      const read = Ignored.inWorkspace({ jj, git, fs, path, home }, workspace)
      const remove = kernel
        .invoke(workspacesRemove, { thread: 't2', confirm: true, force: true })
        .pipe(withInvocation({ participant: { id: 'test-person', kind: 'human' }, scope: {}, correlationId: 'click' }))
      const listed = yield* read
      assert.deepStrictEqual(listed._tag === 'Checked' ? [listed.ignored, listed.saved] : listed.reason, [[], { count: files.length, places: [save] }])

      // The list was read with every file saved; only then something touches the save.
      const copy = path.join(save, '.tmp/shot.png')
      const touches = [
        { name: 'changed', touch: fs.writeFileString(copy, '.tmp/shot.png as cut!!'), brief: 'shot.png (no longer matches its saved copy)' },
        { name: 'removed', touch: fs.remove(copy), brief: 'shot.png' },
      ]
      for (const { name, touch, brief } of touches) {
        yield* touch
        const refused = JSON.stringify(yield* Effect.exit(remove))
        assert.include(refused, 'WorkspaceHasIgnoredFiles', name)
        assert.include(refused, '.tmp/shot.png', name)
        for (const file of files) assert.strictEqual(yield* fs.readFileString(path.join(folder, file)), `${file} as saved`, name)
        const again = yield* read
        assert.strictEqual(again._tag === 'Checked' ? Ignored.brief(again) : again.reason, brief)
      }
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('counts a copy in the project or a save only when it has the same bytes and lies outside the folder', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-saved-copies-' })
      const project = path.join(base, 'project')
      const root = path.join(base, 'copy')
      const home = path.join(base, 'home')
      const names = ['.env', '.env.edited', '.env.linked', '.env.alone', '.env.saved']
      yield* writeAll(root, { '.gitignore': '.env*\n', ...Object.fromEntries(names.map(name => [name, 'TOKEN=1'])) })
      yield* writeAll(project, { '.env': 'TOKEN=1', '.env.edited': 'TOKEN=2' })
      yield* writeAll(path.join(home, 'leftovers/rescued/agent-1700000000000'), { '.env.saved': 'TOKEN=1' })
      // Another copy's save says nothing about this one.
      yield* writeAll(path.join(home, 'leftovers/rescued/agent-b-1700000000000'), { '.env.alone': 'TOKEN=1' })
      yield* fs.symlink(path.join(root, '.env.linked'), path.join(project, '.env.linked'))
      const jj = yield* makeJj({ environment: jjEnvironment })
      yield* jj.text(['git', 'init'], { cwd: root })

      const read = (origin: { readonly id: string; readonly project: string }) => Ignored.inFolder({ jj, fs, path, home }, root, { origin })
      const found = yield* read({ id: 'jj-workspace:agent', project })
      assert.deepStrictEqual(found._tag === 'Checked' ? [...found.ignored].sort() : found.reason, ['.env.alone', '.env.edited', '.env.linked'])
      assert.strictEqual(found._tag === 'Checked' ? found.saved?.count : 0, 2)
      // The project's own version of a file was never its save.
      assert.isUndefined(found._tag === 'Checked' ? found.differing : new Set())

      // The folder itself is never its own copy.
      const itself = yield* read({ id: 'jj-workspace:none', project: root })
      assert.deepStrictEqual(itself._tag === 'Checked' ? [...itself.ignored].sort() : itself.reason, [...names].sort())
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
