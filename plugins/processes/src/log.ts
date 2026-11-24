import { Effect, FileSystem } from 'effect'
import { ProcessControlFailure } from './contracts.ts'
import { logWindow } from './protocol.ts'

const decoder = new TextDecoder()

const readFailure = (file: string) => (cause: { readonly message: string }) =>
  new ProcessControlFailure({
    operation: 'read log',
    message: `could not read ${file}: ${cause.message}`,
    hint: 'The log is written by the supervisor under MAOCODE_HOME/processes/logs. Check that the directory is readable.',
  })

/** Reads at most `length` bytes at `offset`. `undefined` at or past EOF. */
const readAt = (fs: FileSystem.FileSystem, file: string, offset: number, length: number): Effect.Effect<Uint8Array | undefined, ProcessControlFailure> =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fs.open(file)
      const chunk = yield* handle.readAlloc(length, { position: BigInt(offset) })
      return chunk._tag === 'None' ? undefined : chunk.value
    }),
  ).pipe(Effect.mapError(readFailure(file)))

const sizeOf = (fs: FileSystem.FileSystem, file: string): Effect.Effect<number | undefined> =>
  Effect.map(fs.stat(file), info => Number(info.size)).pipe(Effect.orElseSucceed((): number | undefined => undefined))

/** Keeps the last `tail` lines of `text`, and says how many lines were dropped by that cut. */
const lastLines = (text: string, tail: number) => {
  if (text === '') return { text: '', dropped: 0 }
  const trailing = text.endsWith('\n')
  const lines = (trailing ? text.slice(0, -1) : text).split('\n')
  const dropped = Math.max(0, lines.length - tail)
  const kept = dropped === 0 ? lines : lines.slice(dropped)
  return { text: kept.join('\n') + (trailing && kept.length > 0 ? '\n' : ''), dropped }
}

export interface LogTail {
  readonly text: string
  /** Byte offset after `text`; pass it to `processes.follow` as `from`. */
  readonly cursor: number
  /** Older output exists that this window does not contain. */
  readonly truncated: boolean
}

/**
 * The last `tail` lines of a log, read from its end: the whole file is never loaded, so a dev server that has been
 * running for days still answers in bounded time.
 */
export const readLogTail = (fs: FileSystem.FileSystem, file: string, tail: number): Effect.Effect<LogTail, ProcessControlFailure> =>
  Effect.gen(function* () {
    const size = yield* sizeOf(fs, file)
    if (size === undefined || size === 0) return { text: '', cursor: 0, truncated: false }
    const window = Math.min(size, logWindow.maxTailBytes)
    const bytes = yield* readAt(fs, file, size - window, window)
    if (bytes === undefined) return { text: '', cursor: size, truncated: false }
    let text = decoder.decode(bytes)
    // The window can start mid-line (and mid-character): drop up to the first newline so text starts on a line.
    if (window < size) {
      const newline = text.indexOf('\n')
      text = newline < 0 ? '' : text.slice(newline + 1)
    }
    const kept = lastLines(text, tail)
    return { text: kept.text, cursor: size, truncated: window < size || kept.dropped > 0 }
  })

export interface LogChunk {
  readonly text: string
  /** Byte offset after `text`. */
  readonly cursor: number
}

/**
 * New output after `from`. `undefined` means nothing was appended since; a `from` past the file's end (the log was
 * replaced, which the supervisor never does) restarts at zero instead of looping forever.
 */
export const readLogFrom = (fs: FileSystem.FileSystem, file: string, from: number): Effect.Effect<LogChunk | undefined, ProcessControlFailure> =>
  Effect.gen(function* () {
    const size = yield* sizeOf(fs, file)
    if (size === undefined || size === 0) return undefined
    const start = from > size ? 0 : from
    if (start >= size) return undefined
    const length = Math.min(size - start, logWindow.maxTailBytes)
    const bytes = yield* readAt(fs, file, start, length)
    if (bytes === undefined) return undefined
    // A byte cut can split a multi-byte character; leave its remainder for the next read rather than print a replacement.
    const text = decoder.decode(bytes).replace(/\uFFFD+$/u, '')
    return text === '' ? undefined : { text, cursor: start + bytes.length }
  })
