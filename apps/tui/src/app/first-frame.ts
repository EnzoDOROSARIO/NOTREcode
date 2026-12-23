import { installationHomeOf } from '@notrecode/runtime-contracts/cli-settings'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import * as Terminal from 'effect/Terminal'
import { Paint } from '../render/paint.ts'
import { Canvas, type Screen } from '../render/screen.ts'
import type { ColorDepth } from '../render/style.ts'
import { Text } from '../render/text.ts'
import { monoTheme, themeFor, type Theme } from './theme.ts'

/**
 * What a session leaves behind so the next start can paint before it asks the kernel for anything: only what the frame
 * draws. The whole list was 193 KB on a home with a few hundred threads, written again at every update of any of them.
 */
const FirstFrameDocument = Schema.Struct({
  version: Schema.Literal(2),
  /** The titles of the first rows, as the sidebar lists its live threads. */
  titles: Schema.Array(Schema.String),
  /** How many live threads that list held, for the `+N more` line. */
  total: Schema.Number,
})
type FirstRows = Pick<typeof FirstFrameDocument.Type, 'titles' | 'total'>

const decodeFirstFrame = Schema.decodeUnknownOption(Schema.fromJsonString(FirstFrameDocument))
const encodeFirstFrame = Schema.encodeEffect(Schema.fromJsonString(FirstFrameDocument))

/** How many cached rows the first frame draws: what a terminal shows above its last lines, and no more. */
const rowsShown = 8

/** The part of a thread list the frame draws; two lists with the same first rows paint the same frame. */
const firstRowsOf = (threads: ReadonlyArray<{ readonly title: string }>): FirstRows => ({
  titles: threads.slice(0, rowsShown).map(thread => thread.title),
  total: threads.length,
})

/**
 * The 16 hex characters a server's cache file is keyed by, over the origin: the scheme, the host and the port, so two
 * servers never read each other's rows and neither does a local start. WebCrypto is provided here, so a caller needs no
 * crypto service to paint: the hash is this file's business.
 */
const targetKey = (target: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest

    let origin = target
    try {
      origin = new URL(target).origin
    } catch {
      // Not a URL the parser knows: the file stays this target's own, keyed by what the person typed.
    }
    return (yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(origin))).slice(0, 16)
  }).pipe(Effect.provide(Digest.layerWebCrypto))

/**
 * Where the cache lives: `<home>/tui/first-frame.json` for a local start, `<home>/tui/first-frame-<key>.json` for
 * `--url <server>`, under the home every pre-boot reader resolves (`installationHomeOf`: `--home`, else `NOTRECODE_HOME`,
 * else `$HOME/.notrecode`). Reading it is one file read, which is the point: the frame it carries must not wait for a runtime,
 * a socket or a plugin.
 */
const cacheFile = Effect.fn('cache file')(function* (options: {
  readonly home: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly target: string | undefined
}): Effect.fn.Return<string | undefined, never, Path.Path> {
  const path = yield* Path.Path

  const home = installationHomeOf({ env: options.env, path, home: options.home })
  if (home === undefined) return undefined
  const directory = path.join(home, 'tui')
  if (options.target === undefined) return path.join(directory, 'first-frame.json')
  return path.join(directory, `first-frame-${yield* targetKey(options.target)}.json`)
})

/** The cache a previous session left, or `undefined` when there is none, it is unreadable, or it is another version. */
const readFirstFrame = (options: {
  readonly home: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly target: string | undefined
}): Effect.Effect<typeof FirstFrameDocument.Type | undefined, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const file = yield* cacheFile(options)

    if (file === undefined) return undefined
    return Option.getOrUndefined(decodeFirstFrame(yield* fs.readFileString(file)))
  }).pipe(Effect.orElseSucceed(() => undefined))

/**
 * Remembers the threads a session just drew, so the next start paints them while the runtime boots. Written through a
 * temporary file so a kill mid-write leaves the previous list, never half of a new one. A cache that cannot be written
 * is not a failure: the next start simply paints later.
 */
const rememberThreads = (options: {
  readonly home: string | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly target: string | undefined
  readonly threads: ReadonlyArray<{ readonly title: string }>
}): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = yield* cacheFile(options)
    if (file === undefined) return
    const temporary = `${file}.tmp`
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(temporary, yield* encodeFirstFrame({ version: 2, ...firstRowsOf(options.threads) }))
    yield* fs.rename(temporary, file)
  }).pipe(Effect.ignore)

/**
 * The screen the first frame shows: what this terminal is, that the runtime is starting, and the rows the last session
 * left behind, marked as the ones already known. Drawn from a `Screen` and the theme's tokens like every other view, so
 * `--color none` and the mono theme read the same as the terminal that follows.
 */
const firstFrameScreen = (options: {
  readonly rows: FirstRows
  readonly width: number
  readonly height: number
  readonly channel: 'local' | 'remote'
  readonly theme: Theme
}): Screen => {
  const screen = Canvas.create(options.width, options.height)
  const theme = options.theme
  const status = options.channel === 'local' ? '○ connecting' : '○ connecting to that server'
  const room = Math.min(rowsShown, Math.max(0, options.height - 5))
  Canvas.put(screen, 1, 1, 'notre tui', theme.heading)
  Canvas.put(screen, 3 + Text.width('notre tui'), 1, status, theme.muted)
  if (options.rows.total > 0) {
    Canvas.put(screen, 1, 3, 'threads', theme.faint)
    options.rows.titles.slice(0, room).forEach((title, index) => {
      Canvas.put(screen, 3, 4 + index, Text.truncate(title, Math.max(1, options.width - 4)), theme.text)
    })
    if (options.rows.total > room) Canvas.put(screen, 3, 4 + room, `+${String(options.rows.total - room)} more`, theme.faint)
  }
  const footnote = options.height - 2
  if (footnote > 4 + room) Canvas.put(screen, 1, footnote, 'the threads this terminal drew last; the runtime is starting', theme.faint)
  return screen
}

/**
 * The bytes of the first frame: the alternate screen and one synchronized update, at the depth asked for. Bytes rather
 * than a `Screen`, so a caller writes it before it has loaded the loop, the screens or the transport they draw through.
 */
const firstFrameBytes = (options: {
  readonly rows: FirstRows
  readonly size: { readonly columns: number; readonly rows: number }
  readonly color: ColorDepth
  readonly mouse: boolean
  readonly channel: 'local' | 'remote'
}): string => {
  const theme = options.color === 'none' ? monoTheme : themeFor({ scheme: 'dark', depth: options.color })
  const screen = firstFrameScreen({
    rows: options.rows,
    width: options.size.columns > 0 ? options.size.columns : 80,
    height: options.size.rows > 0 ? options.size.rows : 24,
    channel: options.channel,
    theme,
  })
  return `${Paint.enter({ mouse: options.mouse })}${Paint.frame({ previous: undefined, next: screen, depth: options.color, cursor: null })}`
}

/**
 * The frame a person reads while the runtime boots, and the list it drew. `paint` puts it on the terminal before anything
 * is asked of a kernel: the threads a previous session left (a file read), the size, and the color depth are all it
 * needs. `remember` writes that list back once the session's loop knows better, so the next start has rows to draw.
 *
 * `target` is the `--url` this start connects to, or `undefined` for the local runtime: it chooses the cache file, and
 * with it which rows this terminal may paint. Nothing a server drew is ever a local start's rows.
 */
export class FirstFrame {
  static readonly remember = rememberThreads
  static readonly rowsOf = firstRowsOf
  /** Puts the first frame on the terminal; a size or a cache it cannot read still paints. */
  static readonly paint = (options: {
    readonly home: string | undefined
    readonly env: Readonly<Record<string, string | undefined>>
    readonly color: ColorDepth
    readonly mouse: boolean
    readonly target: string | undefined
  }): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path | Terminal.Terminal> =>
    Effect.gen(function* () {
      const terminal = yield* Terminal.Terminal
      const cached = yield* readFirstFrame(options)
      const columns = yield* terminal.columns
      const rows = yield* terminal.rows
      yield* terminal.display(
        firstFrameBytes({
          rows: cached ?? { titles: [], total: 0 },
          size: { columns, rows },
          color: options.color,
          mouse: options.mouse,
          channel: options.target === undefined ? 'local' : 'remote',
        }),
      )
    }).pipe(Effect.ignore)
}
