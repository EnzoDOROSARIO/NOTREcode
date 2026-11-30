import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { readLogFrom } from '../src/log.ts'

/** 🙂 as the four bytes a UTF-8 write produces, so a test can append half of it. */
const thinking = [0xf0, 0x9f, 0x99, 0x82] as const

const bytes = (...parts: ReadonlyArray<ReadonlyArray<number>>) => new Uint8Array(parts.flat())

const ascii = (text: string) => Array.from(new TextEncoder().encode(text))

describe('log reading across UTF-8 boundaries', () => {
  it.live('polls a log appended in the middle of a character and returns the whole character once it lands', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'log.txt')
      yield* fs.writeFile(file, bytes(ascii('one\n'), thinking.slice(0, 2)))
      // The half-written character is not decoded: the cursor stays on the ASCII byte so the next poll re-reads those two bytes.
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 0), { text: 'one\n', cursor: 4 })
      yield* fs.writeFile(file, new Uint8Array(thinking.slice(2)), { flag: 'a' })
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 4), { text: '🙂', cursor: 8 })
      assert.isUndefined(yield* readLogFrom(fs, file, 8))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
