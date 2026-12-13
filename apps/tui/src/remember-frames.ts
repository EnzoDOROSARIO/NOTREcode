import { Effect, FileSystem, Path } from 'effect'
import { FirstFrame } from './app/first-frame.ts'
import type { Model } from './app/model.ts'
import type { Frame } from './app/view.ts'

/**
 * The loop's `onFrame` that keeps the target's `<home>/tui/first-frame*.json` current, so the next start paints this session's rows.
 * It writes only when the thread list changed, and never from a `connecting` or `failed` model: a connection that knows
 * nothing about the threads must not erase the list the last one left.
 */
export const rememberFrames = (options: {
  readonly home: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  /** The server this session reads, or `undefined` for the local runtime: each target keeps its own file. */
  readonly target: string | undefined
}) =>
  Effect.gen(function* () {
    // Captured here: the loop calls `onFrame` with no requirements.
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    let remembered: string | undefined
    return (_frame: Frame, model: Model): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (model.connection === 'connecting' || model.connection === 'failed') return
        const signature = model.threads.map(thread => `${thread.id}:${String(thread.updatedAt)}`).join(',')
        if (signature === remembered) return
        remembered = signature
        yield* FirstFrame.remember({ home: options.home, env: options.env, target: options.target, threads: model.threads }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        )
      })
  })
