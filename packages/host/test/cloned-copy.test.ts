import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { ClonedCopy } from '../src/cloned-copy.ts'

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, spawner => spawner.string(ChildProcess.make(command, [...args], { stdin: 'ignore' })))

/** The bytes the files alone own on APFS (`ATTR_CMNEXT_PRIVATESIZE`), which `stat` cannot tell. */
const privateBytes = (files: ReadonlyArray<string>) =>
  Effect.map(
    run('python3', [
      '-I',
      '-c',
      `import ctypes, os, sys
total = 0
for name in sys.argv[1:]:
    attrs = (ctypes.c_uint32 * 6)(5, 0, 0, 0, 0, 8)
    data = (ctypes.c_uint32 * 3)()
    assert ctypes.CDLL(None).getattrlist(os.fsencode(name), attrs, data, 12, 33) == 0 and data[0] == 12
    total += data[1] + (data[2] << 32)
print(total)`,
      ...files,
    ]),
    Number,
  )

describe('a copy that shares its blocks', () => {
  // `darwin` asks the system's `cp` for a clone and falls back to the plain copy on a machine whose `cp` has none.
  // Only a Mac can say which blocks a file shares.
  it.effect.each(['darwin', 'linux'])('copies more names than one command takes, and a folder into one already there (%s)', platform =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const input = { fs, spawner: yield* ChildProcessSpawner.ChildProcessSpawner, platform }
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cloned-copy-' })
      const [from, to, merged] = [path.join(root, 'from'), path.join(root, 'to'), path.join(root, 'merged')]
      yield* Effect.forEach([from, to, merged], dir => fs.makeDirectory(dir))
      const names = Array.from({ length: 501 }, (_, at) => `-chunk ${at}.mjs`)
      const text = (name: string) => `${name}\n${'x'.repeat(5000)}`
      yield* Effect.forEach([...names, 'left.mjs'], name => fs.writeFileString(path.join(from, name), text(name)), { discard: true })
      yield* ClonedCopy.files(input, names, from, to)
      yield* ClonedCopy.files(input, [], from, to)
      assert.deepStrictEqual((yield* fs.readDirectory(to)).toSorted(), names.toSorted(), 'the named files and no other')
      for (const name of names) assert.strictEqual(yield* fs.readFileString(path.join(to, name)), text(name))

      yield* fs.writeFileString(path.join(merged, 'own.txt'), 'only here')
      yield* ClonedCopy.folder(input, from, merged)
      assert.deepStrictEqual((yield* fs.readDirectory(merged)).toSorted(), [...names, 'left.mjs', 'own.txt'].toSorted(), 'merged, not nested')

      if (platform === 'darwin' && (yield* run('uname', ['-s'])).trim() === 'Darwin')
        assert.strictEqual(yield* privateBytes([to, merged].flatMap(dir => names.map(name => path.join(dir, name)))), 0, 'every copy shares its blocks')
      yield* fs.writeFileString(path.join(to, '-chunk 0.mjs'), 'changed')
      assert.strictEqual(yield* fs.readFileString(path.join(from, '-chunk 0.mjs')), text('-chunk 0.mjs'), 'a change on one side stays there')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('answers the error of the plain copy when neither way can copy', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const input = { fs, spawner: yield* ChildProcessSpawner.ChildProcessSpawner, platform: 'darwin' }
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cloned-copy-' })
      const failed = yield* Effect.flip(ClonedCopy.files(input, ['missing.mjs'], root, path.join(root, 'to')))
      assert.strictEqual(failed._tag, 'PlatformError')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
