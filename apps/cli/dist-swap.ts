import { Effect, FileSystem, Path } from 'effect'

/** The chunks a published build carried over from the one before it, one name per line, beside them. */
const carriedFile = '.carried'

const readLines = (fs: FileSystem.FileSystem, file: string) =>
  Effect.map(
    Effect.orElseSucceed(fs.readFileString(file), () => ''),
    text => new Set(text.split('\n').filter(line => line !== '')),
  )

/**
 * Publishes the build in `stage` as `dist` without a moment where a running process finds neither: a `notre serve` started
 * from the previous bundle imports its lazy chunks from `dist/chunks` by content-hashed name, so the previous build's own
 * chunks are copied into the new one (one generation: chunks it carried itself are dropped), then two renames swap the
 * directories and the previous one is removed. Before this, the build removed `dist` first and the running server answered
 * HTTP 500 "Cannot find module …/dist/chunks/…" until a restart (daily-drive 2026-12-06 P2).
 */
export const publishDist = Effect.fn('cli dist publish')(function* (options: { readonly stage: string; readonly dist: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const previousChunks = path.join(options.dist, 'chunks')
  const stageChunks = path.join(options.stage, 'chunks')
  if (yield* fs.exists(previousChunks)) {
    const carried = yield* readLines(fs, path.join(previousChunks, carriedFile))
    const fresh = new Set(yield* fs.readDirectory(stageChunks))
    const carry = (yield* fs.readDirectory(previousChunks)).filter(name => name !== carriedFile && !carried.has(name) && !fresh.has(name))
    yield* Effect.forEach(carry, name => fs.copyFile(path.join(previousChunks, name), path.join(stageChunks, name)), { discard: true })
    if (carry.length > 0) yield* fs.writeFileString(path.join(stageChunks, carriedFile), `${carry.sort().join('\n')}\n`)
  }
  if (!(yield* fs.exists(options.dist))) return yield* fs.rename(options.stage, options.dist)
  const previous = `${options.dist}.prev`
  yield* fs.remove(previous, { recursive: true, force: true })
  yield* fs.rename(options.dist, previous)
  yield* fs.rename(options.stage, options.dist)
  yield* fs.remove(previous, { recursive: true, force: true })
})
