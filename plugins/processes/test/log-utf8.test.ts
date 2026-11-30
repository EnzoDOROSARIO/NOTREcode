import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { readLogFrom } from '../src/log.ts'
import { logWindow } from '../src/protocol.ts'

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

  it.live('keeps a literal replacement character that ends a read, rather than mistaking it for a cut sequence', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'log.txt')
      // U+FFFD written by the child itself: three complete bytes that must survive the boundary check.
      yield* fs.writeFile(file, bytes(ascii('a'), [0xef, 0xbf, 0xbd]))
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 0), { text: 'a\uFFFD', cursor: 4 })
      yield* fs.writeFile(file, bytes(ascii('b'), [0xef, 0xbf, 0xbd]), { flag: 'a' })
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 4), { text: 'b\uFFFD', cursor: 8 })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('leaves a character the read cap cuts for the next read, and still advances over malformed bytes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'log.txt')
      const room = logWindow.maxTailBytes - 2
      yield* fs.writeFile(file, bytes(ascii('a'.repeat(room)), thinking))
      const first = yield* readLogFrom(fs, file, 0)
      // The cap is unchanged, so the read stops two bytes into the emoji and resumes exactly there.
      assert.strictEqual(first?.text.length, room)
      assert.strictEqual(first?.cursor, room)
      assert.deepStrictEqual(yield* readLogFrom(fs, file, room), { text: '🙂', cursor: room + 4 })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('advances over a lone continuation byte instead of stalling on it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, 'log.txt')
      // No lead byte can follow a stray continuation, so the decoder's replacement character is the whole answer and the
      // cursor must move past it: otherwise `processes.follow` polls the same byte forever.
      yield* fs.writeFile(file, bytes([0x80]))
      assert.deepStrictEqual(yield* readLogFrom(fs, file, 0), { text: '\uFFFD', cursor: 1 })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
