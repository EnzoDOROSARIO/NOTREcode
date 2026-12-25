import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { FolderProcesses } from '../src/folder-processes.ts'
import { services } from './harness.ts'

const twoFolders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-folder-processes-' })
  const folder = path.join(base, 'thread-a')
  const below = path.join(folder, 'src', 'deep')
  // Its name starts with the other folder's name: a comparison without the slash would mix them up.
  const beside = path.join(base, 'thread-ab')
  yield* fs.makeDirectory(below, { recursive: true })
  yield* fs.makeDirectory(beside)

  return { fs, path, spawner, base, folder, below, beside }
})

describe('the processes that work in a workspace folder', () => {
  it.live('names a process whose working folder is below it, and none of the folder beside it', () =>
    Effect.gen(function* () {
      const { fs, spawner, folder, below, beside } = yield* twoFolders
      // `cat` waits on its open input, so it works there until the scope ends.
      const child = yield* spawner.spawn(ChildProcess.make('cat', [], { cwd: below, stdout: 'ignore', stderr: 'ignore' }))
      const found = yield* FolderProcesses.workingIn({ fs, spawner }, folder)
      assert.deepStrictEqual(found, [`cat (process ${child.pid}) works in ${yield* fs.realPath(below)}`])
      assert.deepStrictEqual(yield* FolderProcesses.workingIn({ fs, spawner }, beside), [])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a list that cannot be read counts as a holder, so the folder stays', () =>
    Effect.gen(function* () {
      const { fs, path, spawner, base, folder } = yield* twoFolders
      const noLsof = ChildProcessSpawner.make(() => fs.readFileString(path.join(base, 'no such program')).pipe(Effect.andThen(Effect.never)))
      const [missing, ...rest] = yield* FolderProcesses.workingIn({ fs, spawner: noLsof }, folder)
      assert.deepStrictEqual(rest, [])
      assert.include(missing ?? '', 'nobody can tell which processes work in it')
      // A program that answers nothing: this very process has a working folder, so an empty list was not read.
      const silent = ChildProcessSpawner.make(() => spawner.spawn(ChildProcess.make('true', [])))
      assert.include((yield* FolderProcesses.workingIn({ fs, spawner: silent }, folder)).join(), 'lsof listed none')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
