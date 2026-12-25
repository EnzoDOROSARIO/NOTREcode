import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { workspacesRemove } from '../src/contracts.ts'
import { makeStore } from '../src/store.ts'
import { services, workspaceKernel } from './harness.ts'

/** What a person may still want to read in a folder whose `.jj` went: some of it under names a build uses. */
const files = ['.tmp/shot.png', '.tmp/shot-phone.png', '.tmp/page.html', '.tmp/report.md', 'build/council.html', 'dist/notes.txt']

const lostWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const kernel = yield* workspaceKernel()
  const store = makeStore(yield* SqlClient.SqlClient)
  const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lost-checkout-' })
  const folder = path.join(base, 'thread-t1')
  yield* Effect.forEach(files, file =>
    fs.makeDirectory(path.join(folder, path.dirname(file)), { recursive: true }).pipe(Effect.andThen(fs.writeFileString(path.join(folder, file), file))),
  )
  yield* store.insert({ thread: 't1', project: path.join(base, 'gone'), name: 'thread-t1', path: folder, base: 'main', vcs: 'jj', createdAt: 1, repos: [] })

  return { fs, path, kernel, folder }
})

describe('a workspace folder that lost its checkout and still holds files', () => {
  it.live('force deletes nothing in it, for a person, an agent or an automation, and the refusal counts what is there', () =>
    Effect.gen(function* () {
      const { fs, path, kernel, folder } = yield* lostWorkspace
      yield* Effect.forEach(['human', 'agent', 'automation'] as const, kind =>
        Effect.gen(function* () {
          const refused = yield* kernel
            .invoke(workspacesRemove, { thread: 't1', confirm: true, force: true })
            .pipe(withInvocation({ participant: { id: `test-${kind}`, kind }, scope: {}, correlationId: kind }), Effect.exit)
          for (const file of files) assert.isTrue(yield* fs.exists(path.join(folder, file)), `${kind}: ${file} is gone`)
          assert.include(JSON.stringify(refused), 'WorkspaceHasIgnoredFiles')
          assert.include(JSON.stringify(refused), '6 ignored files no commit carries (2 pictures, 2 pages, 1 report)')
          assert.include(JSON.stringify(refused), '.tmp/page.html, .tmp/report.md', `${kind}: the files are named`)
        }),
      )

      // Emptied, the folder may go: nothing is left to lose.
      yield* fs.remove(folder, { recursive: true })
      yield* fs.makeDirectory(path.join(folder, '.tmp'), { recursive: true })
      yield* kernel.invoke(workspacesRemove, { thread: 't1', confirm: true, force: true })
      assert.isFalse(yield* fs.exists(folder), 'the empty folder is deleted')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
