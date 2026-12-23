import { Clock, Effect, FileSystem, Path } from 'effect'
import { FirstFrame } from './app/first-frame.ts'
import type { Model } from './app/model.ts'
import type { Frame } from './app/view.ts'

/** While agents work the first rows trade places several times a second; the file follows at most this often. */
const rewriteAfterMillis = 10_000

/**
 * The loop's `onFrame` that keeps the target's `<home>/tui/first-frame*.json` current, so the next start paints this session's rows.
 * It writes only when the rows a first frame draws changed, a list that already has rows at most every ten seconds (a
 * start may paint an order that old, and corrects it when the runtime answers) or on the frame that leaves, and never
 * from a `connecting` or `failed` model: a connection that knows nothing about the threads must not erase the list the
 * last one left.
 */
export const rememberFrames = Effect.fn('remember frames')(function* (options: {
  readonly home: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  /** The server this session reads, or `undefined` for the local runtime: each target keeps its own file. */
  readonly target: string | undefined
}) {
  // Captured here: the loop calls `onFrame` with no requirements.
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  let remembered: { readonly signature: string; readonly at: number; readonly rows: number } | undefined
  return (_frame: Frame, model: Model): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (model.connection === 'connecting' || model.connection === 'failed') return
      const signature = JSON.stringify(FirstFrame.rowsOf(model.threads))
      if (signature === remembered?.signature) return
      const at = yield* Clock.currentTimeMillis
      if (remembered !== undefined && !model.quit && remembered.rows > 0 && at - remembered.at < rewriteAfterMillis) return
      remembered = { signature, at, rows: model.threads.length }
      yield* FirstFrame.remember({ home: options.home, env: options.env, target: options.target, threads: model.threads }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )
    })
})
