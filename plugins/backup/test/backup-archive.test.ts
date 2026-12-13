import { assert, describe, it } from '@effect/vitest'
import { ChildProcess } from 'effect/process'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { BackupArchive } from '../src/backup-archive.ts'
import { platform, scratch } from './harness.ts'

/**
 * What a backup has to survive to be portable: a path whose UTF-8 bytes cross the 100-byte tar name field in the middle
 * of a character. A ustar header holds 100 bytes, so a name that does not fit travels in the GNU long-name entry ahead
 * of it — and a writer that truncated by character count instead of by byte, or that cut the field at a byte inside a
 * sequence, would hand GNU tar and this reader two different names for the same file.
 *
 * The fixtures are synthetic (`home/` plus one repeated character), never a real home: a name here is a number of bytes,
 * not something a person has on disk.
 */

/** `home/` plus `repeat` copies of `character`, whose byte length is what crosses the boundary. */
const name = (character: string, repeat: number) => `home/${character.repeat(repeat)}`

/** 99 bytes: the last name that still fits the header, with room for its terminating zero. */
const fitsExactly = name('ñ', 47)

/** 102 bytes, and byte 99 is the second half of an `ä`: the field ends inside a two-byte sequence. */
const splitsTwoByte = `home/x${'ä'.repeat(48)}`

/** 101 bytes, and byte 99 is the second byte of a `日`: the field ends inside a three-byte sequence. */
const splitsThreeByte = name('日', 32)

/** An ASCII path, exactly 100 bytes, which no longer fits even though every character is one byte wide. */
const asciiAtBoundary = `home/${'a'.repeat(95)}`

const bytesOf = (text: string) => new TextEncoder().encode(text)

/** Bytes that are not text: every value, so a padded or re-encoded payload cannot pass. */
const binary = new Uint8Array(Array.from({ length: 300 }, (_, index) => (index * 37 + 11) % 256))

const fixture = [
  { path: fitsExactly, bytes: bytesOf('fits the header\n') },
  { path: splitsTwoByte, bytes: binary },
  { path: splitsThreeByte, bytes: new Uint8Array(0) },
  { path: asciiAtBoundary, bytes: bytesOf('the same boundary in ASCII\n') },
]

const mtime = 1_700_000_000

/** A scratch home holding one archive; `entries` are what the writer is given. */
const archiveOf = (entries: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dirs = yield* scratch
    const target = path.join(dirs.home, 'archive.tar.gz')
    yield* fs.makeDirectory(dirs.home, { recursive: true })
    const written = yield* BackupArchive.write({ target, entries, mtime })

    return { target, written, root: dirs.home }
  })

/**
 * A name as `tar -t` lists it, back to its text. BSD tar prints the raw UTF-8 bytes; GNU tar, outside a UTF-8 locale,
 * prints each non-ASCII byte as a `\ooo` octal escape. Both are the same name, so the listing reads either way.
 */
const listedName = (line: string): string =>
  new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(
      line.split(/(\\[0-7]{3})/u).flatMap(part => (/^\\[0-7]{3}$/u.test(part) ? [Number.parseInt(part.slice(1), 8)] : [...new TextEncoder().encode(part)])),
    ),
  )

describe('the names a backup archive carries', () => {
  it.live('places each fixture on the side of the 100-byte name boundary it was chosen for', () =>
    Effect.sync(() => {
      assert.strictEqual(bytesOf(fitsExactly).length, 99, 'the short fixture is the largest name that still fits')
      assert.strictEqual(bytesOf(splitsTwoByte).length, 102)
      assert.strictEqual(bytesOf(splitsThreeByte).length, 101)
      assert.strictEqual(bytesOf(asciiAtBoundary).length, 100)
      // A writer that has no long-name entry keeps 99 bytes of the name and puts the terminating zero at byte 99, so for
      // the multibyte fixtures that prefix is not a whole string. Strict decoding is what says so, so the fixtures
      // cannot drift off the boundary unnoticed.
      const strict = new TextDecoder('utf-8', { fatal: true })
      const whole = (text: string) => {
        try {
          strict.decode(new TextEncoder().encode(text).subarray(0, 99))
          return true
        } catch {
          return false
        }
      }
      assert.isFalse(whole(splitsTwoByte), 'the two-byte fixture is cut inside a character')
      assert.isFalse(whole(splitsThreeByte), 'the three-byte fixture is cut inside a character')
      assert.isTrue(whole(fitsExactly), 'the short fixture is cut at its own end')
      assert.isTrue(whole(asciiAtBoundary), 'the ASCII fixture is cut at its own end')
      // A payload is only a fair test if it is every byte value: 300 samples of a step coprime with 256 cover all of them.
      assert.deepStrictEqual(
        [...new Set(binary)].sort((left, right) => left - right),
        Array.from({ length: 256 }, (_, byte) => byte),
      )
    }),
  )

  it.live('keeps the exact multibyte name and its bytes through write and open', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const archive = yield* archiveOf(fixture)
      yield* Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* BackupArchive.open(archive.target)
          assert.deepStrictEqual(
            [...opened.ranges.keys()],
            fixture.map(entry => entry.path),
            'every name comes back byte for byte, in order',
          )
          for (const entry of fixture) {
            const read = yield* opened.bytesOf(entry.path)
            assert.deepStrictEqual(read, entry.bytes, `${bytesOf(entry.path).length} bytes of name: the payload is what was written`)
            const streamed = yield* Stream.runCollect(yield* opened.streamOf(entry.path))
            const joined = new Uint8Array(entry.bytes.length)
            let at = 0
            for (const chunk of streamed) {
              joined.set(chunk, at)
              at += chunk.length
            }
            assert.strictEqual(at, entry.bytes.length, 'the stream reads the whole payload')
            assert.deepStrictEqual(joined, entry.bytes, 'the stream reads the same payload as bytesOf')
          }
        }),
      )
      assert.match(archive.written.sha256, /^[0-9a-f]{64}$/)
      assert.isAbove(archive.written.bytes, 0)
      assert.isTrue(yield* fs.exists(archive.target))
    }).pipe(Effect.provide(platform)),
  )

  it.live('writes a GNU long-name entry only for names that do not fit the header', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const tarOf = (entry: { readonly path: string; readonly bytes: Uint8Array }) =>
        Effect.scoped(
          Effect.gen(function* () {
            const archive = yield* archiveOf([entry])
            const opened = yield* BackupArchive.open(archive.target)

            return new TextDecoder().decode(yield* fs.readFile(opened.tar))
          }),
        )
      // The two sides of the boundary on their own: a name that fits carries no long-name entry, one byte more does.
      assert.notInclude(yield* tarOf({ path: fitsExactly, bytes: bytesOf('short\n') }), '././@LongLink')
      for (const each of [asciiAtBoundary, splitsTwoByte, splitsThreeByte]) {
        assert.include(yield* tarOf({ path: each, bytes: bytesOf('long\n') }), '././@LongLink')
      }
    }).pipe(Effect.provide(platform)),
  )

  it.live(
    'hands the system tar, GNU or BSD, the same names and payloads',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const archive = yield* archiveOf(fixture)
        const gzipped = yield* fs.readFile(archive.target)
        const run = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const child = yield* ChildProcess.make('tar', [...args], { cwd: archive.root, stderr: 'inherit', stdin: Stream.make(gzipped) })
            const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode], {
              concurrency: 2,
            })

            return { stdout, code: Number(code) }
          })
        // An integration claim: the system tar reads the archive, so this is not our writer agreeing with our reader.
        const listed = yield* run(['-tzf', '-'])
        assert.strictEqual(listed.code, 0, 'tar lists the archive')
        assert.deepStrictEqual(
          listed.stdout.split('\n').filter(Boolean).map(listedName),
          fixture.map(entry => entry.path),
        )

        const extracted = path.join(archive.root, 'extracted')
        yield* fs.makeDirectory(extracted, { recursive: true })
        const unpacked = yield* run(['-xzf', '-', '-C', extracted])
        assert.strictEqual(unpacked.code, 0, 'tar extracts the archive')
        for (const entry of fixture) {
          assert.deepStrictEqual(yield* fs.readFile(path.join(extracted, entry.path)), entry.bytes, 'tar writes back the bytes we wrote')
        }
      }).pipe(Effect.provide(platform), Effect.scoped),
    // One real `tar` over a few hundred bytes, twice.
    20_000,
  )
})
