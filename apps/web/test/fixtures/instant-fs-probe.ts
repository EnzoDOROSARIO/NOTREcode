import { Effect, FileSystem, Option, PlatformError } from 'effect'
import { layer } from '../../src/web/instant/file-system.ts'

/**
 * Drives the browser `FileSystem` layer inside a real Chromium page, from a real folder handle: the browser test runner
 * (vitest) is Node-only, and the handle type only exists in the page. The page imports this module by URL, so it must
 * stay free of `node:` imports and of anything the page does not load.
 *
 * `navigator.storage.getDirectory()` returns the same `FileSystemDirectoryHandle` `showDirectoryPicker()` does (OPFS),
 * so the layer is exercised against a real implementation, not a stand-in: only the native picker UI is replaced.
 */

const describeFailure = (error: unknown): string => {
  if (PlatformError.isPlatformError(error)) return `${error.reason._tag}: ${error.message}`
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

interface Check {
  readonly name: string
  readonly run: (fs: FileSystem.FileSystem) => Effect.Effect<void, unknown>
}

const expect = (condition: boolean, message: string): Effect.Effect<void, string> => (condition ? Effect.void : Effect.fail(message))

/** The tag of the failure an effect produced, or `Success` when it did not fail. */
const failureOf = (run: Effect.Effect<unknown, unknown>): Effect.Effect<{ readonly tag: string; readonly detail: string }> =>
  Effect.flip(run).pipe(
    Effect.map(error => ({ tag: PlatformError.isPlatformError(error) ? error.reason._tag : 'not a PlatformError', detail: describeFailure(error) })),
    Effect.catch(() => Effect.succeed({ tag: 'Success', detail: 'the effect did not fail' })),
  )

const expectFailure = (options: {
  readonly name: string
  readonly run: Effect.Effect<unknown, unknown>
  readonly reason: string
}): Effect.Effect<void, string> =>
  Effect.flatMap(failureOf(options.run), failure =>
    failure.tag === options.reason
      ? Effect.void
      : Effect.fail(`${options.name}: expected a ${options.reason} PlatformError, got ${failure.tag} (${failure.detail})`),
  )

/** A fresh folder per run: OPFS persists across pages in one browser profile, so a stale `a/b.txt` would change `stat`. */
const freshRoot = async (): Promise<FileSystemDirectoryHandle> => {
  const opfs = await navigator.storage.getDirectory()
  try {
    await opfs.removeEntry('instant-fs-probe', { recursive: true })
  } catch {
    // Absent on the first run: nothing to clear.
  }
  return opfs.getDirectoryHandle('instant-fs-probe', { create: true })
}

const checks: ReadonlyArray<Check> = [
  {
    name: 'write then read',
    run: fs =>
      Effect.gen(function* () {
        yield* fs.makeDirectory('/a', { recursive: true })
        yield* fs.writeFileString('/a/b.txt', 'hello from the page\n')
        const text = yield* fs.readFileString('/a/b.txt')
        yield* expect(text === 'hello from the page\n', `readFileString returned ${JSON.stringify(text)}`)
        const bytes = yield* fs.readFile('/a/b.txt')
        yield* expect(new TextDecoder().decode(bytes) === 'hello from the page\n', `readFile returned ${bytes.length} bytes`)
      }),
  },
  {
    name: 'readDirectory',
    run: fs =>
      Effect.gen(function* () {
        yield* fs.writeFileString('/a/c.txt', 'c')
        const names = yield* fs.readDirectory('/a')
        yield* expect(names.includes('b.txt') && names.includes('c.txt'), `readDirectory returned ${JSON.stringify(names)}`)
        const recursive = yield* fs.readDirectory('/', { recursive: true })
        yield* expect(
          recursive.includes('a') && recursive.includes('a/b.txt') && recursive.includes('a/c.txt'),
          `recursive readDirectory returned ${JSON.stringify(recursive)}`,
        )
        const entries = yield* fs.readDirectoryEntries('/a')
        const file = entries.find(entry => entry.name === 'b.txt')
        yield* expect(file?.type === 'File', `readDirectoryEntries typed b.txt as ${file?.type ?? 'missing'}`)
      }),
  },
  {
    name: 'stat and exists',
    run: fs =>
      Effect.gen(function* () {
        const info = yield* fs.stat('/a/b.txt')
        yield* expect(info.type === 'File', `stat typed b.txt as ${info.type}`)
        yield* expect(Number(info.size) === 20, `stat sized b.txt ${Number(info.size)} instead of 20`)
        yield* expect(Option.isSome(info.mtime), 'stat gave no mtime')
        yield* expect((yield* fs.exists('/a/b.txt')) === true, 'exists said a written file does not exist')
        yield* expect((yield* fs.exists('/a/missing.txt')) === false, 'exists said a missing file exists')
        const directory = yield* fs.stat('/a')
        yield* expect(directory.type === 'Directory', `stat typed /a as ${directory.type}`)
        yield* expect((yield* fs.exists('/')) === true, 'exists said the root does not exist')
      }),
  },
  {
    name: 'paths above the picked root are refused',
    run: fs =>
      Effect.gen(function* () {
        yield* expectFailure({ name: 'readFileString', run: fs.readFileString('/../outside.txt'), reason: 'BadArgument' })
        yield* expectFailure({ name: 'writeFileString', run: fs.writeFileString('/a/../../outside.txt', 'nope'), reason: 'BadArgument' })
        yield* expectFailure({ name: 'exists', run: fs.exists('/a/../..'), reason: 'BadArgument' })
        yield* expectFailure({ name: 'stat', run: fs.stat('/..'), reason: 'BadArgument' })
        yield* expectFailure({ name: 'remove', run: fs.remove('/../outside.txt'), reason: 'BadArgument' })
        // A `..` that stays inside is normalized, not refused: `/a/../a/b.txt` is `/a/b.txt`.
        const inside = yield* fs.readFileString('/a/../a/b.txt')
        yield* expect(inside === 'hello from the page\n', `normalizing an inside .. read ${JSON.stringify(inside)}`)
      }),
  },
  {
    name: 'unimplemented operations still fail',
    run: fs =>
      Effect.gen(function* () {
        yield* expectFailure({ name: 'readLink', run: fs.readLink('/a/b.txt'), reason: 'BadArgument' })
        yield* expectFailure({ name: 'rename', run: fs.rename('/a/b.txt', '/a/d.txt'), reason: 'NotFound' })
        yield* expectFailure({ name: 'chmod', run: fs.chmod('/a/b.txt', 0o644), reason: 'NotFound' })
      }),
  },
  {
    name: 'missing files are NotFound, so isNotFound works',
    run: fs =>
      Effect.gen(function* () {
        yield* expectFailure({ name: 'readFileString', run: fs.readFileString('/a/nope.txt'), reason: 'NotFound' })
        yield* expectFailure({ name: 'readDirectory', run: fs.readDirectory('/nope'), reason: 'NotFound' })
        yield* expectFailure({ name: 'stat', run: fs.stat('/a/nope.txt'), reason: 'NotFound' })
      }),
  },
  {
    name: 'realPath normalizes and checks existence',
    run: fs =>
      Effect.gen(function* () {
        const real = yield* fs.realPath('/a/./b.txt')
        yield* expect(real === '/a/b.txt', `realPath returned ${real}`)
        yield* expectFailure({ name: 'realPath', run: fs.realPath('/a/nope.txt'), reason: 'NotFound' })
      }),
  },
  {
    name: 'remove then exists is false',
    run: fs =>
      Effect.gen(function* () {
        yield* fs.remove('/a/c.txt')
        yield* expect((yield* fs.exists('/a/c.txt')) === false, 'removed file still exists')
        yield* expectFailure({ name: 'remove', run: fs.remove('/a/c.txt'), reason: 'NotFound' })
        // `force` makes an absent path a no-op, and files come back out of a directory.
        yield* fs.remove('/a/c.txt', { force: true })
        yield* fs.writeFileString('/a/c.txt', 'c')
        yield* expectFailure({ name: 'remove', run: fs.remove('/a'), reason: 'Busy' })
        yield* fs.remove('/a', { recursive: true })
        yield* expect((yield* fs.exists('/a')) === false, 'removed directory still exists')
      }),
  },
]

/** Failure strings, one per broken check: an empty array means the layer behaved. */
export const run = async (): Promise<ReadonlyArray<string>> => {
  const root = await freshRoot()
  const failures: Array<string> = []
  for (const check of checks)
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        return yield* check.run(fs)
      }).pipe(
        Effect.provide(layer(root)),
        Effect.catch(error => Effect.sync(() => failures.push(`${check.name}: ${describeFailure(error)}`))),
      ),
    )
  return failures
}
