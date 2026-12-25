// oxlint-disable-next-line no-restricted-imports -- a thread started from text, to copy the log beside the server's own connection; no Effect service does that
import { Worker } from 'node:worker_threads'
import { Duration, Effect, Option, Queue, Schema } from 'effect'

/** What the thread says: `ready` once the file is open, then one line per copy, also when there was nothing to copy. */
const Said = Schema.Union([
  Schema.Struct({ ready: Schema.Literal(true) }),
  Schema.Struct({ log: Schema.Finite, copied: Schema.Finite, pageBytes: Schema.Finite, millis: Schema.Finite }),
])
const decodeSaid = Schema.decodeUnknownEffect(Said)

/**
 * The thread's whole program, as text: a bundle has no second file to find, and nothing but Node's own modules is loaded
 * into it (11.5 MB and 25 ms, m1, 2026-12-25).
 *
 * It copies when the time is up or when enough pages wait, always PASSIVE, which waits for nobody and holds up no writer.
 * Twice in a row: SQLite starts the log over only when a write finds every page copied, and writes go on during the first
 * copy. The second one takes a few pages and nearly always catches up. `mode=rw` never creates a file that is gone.
 */
const program = `
const { DatabaseSync } = require('node:sqlite')
const { parentPort, workerData } = require('node:worker_threads')
const { pathToFileURL } = require('node:url')
const file = pathToFileURL(workerData.filename)
file.searchParams.set('mode', 'rw')
const db = new DatabaseSync(file)
db.exec('PRAGMA synchronous = NORMAL')
const look = db.prepare('PRAGMA wal_checkpoint(NOOP)')
const copy = db.prepare('PRAGMA wal_checkpoint(PASSIVE)')
const pageBytes = db.prepare('PRAGMA page_size').get().page_size
let last = performance.now()
setInterval(() => {
  const start = performance.now()
  const waiting = look.get()
  if (start - last < workerData.every && waiting.log - waiting.checkpointed < workerData.pages) return
  copy.get()
  const now = copy.get()
  last = performance.now()
  parentPort.postMessage({ log: now.log, copied: now.checkpointed, pageBytes, millis: last - start })
}, Math.min(workerData.every, 1000))
parentPort.postMessage({ ready: true })
`

/** Pages waiting in the log that start a copy before its time: half of what the server's own connection allows (32 MB). */
const pagesWaiting = 4_000

const megabytes = (pages: number, pageBytes: number) => `${((pages * pageBytes) / 1024 / 1024).toFixed(1)} MB`

/** A log this long (64 MB) is past what copies in time leave behind: a read that stays open holds it back. */
const pagesTooLong = 16_000

export interface LogCopierOptions {
  readonly filename: string
  readonly every: Duration.Input
  /**
   * How long past `every` the thread may stay silent, twice in a row, before the server copies again itself. Twice: a
   * process that was stopped (a laptop asleep) finds the first wait over before its thread had a chance to speak.
   */
  readonly silence?: Duration.Input | undefined
  readonly pagesTooLong?: number | undefined
  /** Runs once the thread has the file open, before its first copy counts on it: the server stops copying by itself. */
  readonly onReady: Effect.Effect<void>
}

/**
 * Copies the log of the database at `filename` on a thread of its own until that thread fails or falls silent, then
 * answers why. A thread and not a process: nobody waits for its answer, so it never has to be killed inside a statement.
 * Closing the scope ends it, after the copy it may be in.
 */
export const runLogCopier = (options: LogCopierOptions) =>
  Effect.gen(function* () {
    const every = Duration.toMillis(options.every)
    const said = yield* Queue.unbounded<{ readonly message: unknown } | { readonly ended: string }>()
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const worker = new Worker(program, {
          eval: true,
          name: 'database-log',
          workerData: { filename: options.filename, every, pages: pagesWaiting },
          // No preload of the server's: it only needs Node itself.
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 2 },
        })
        worker.on('message', message => Queue.offerUnsafe(said, { message }))
        worker.on('error', error => Queue.offerUnsafe(said, { ended: String(error) }))
        worker.on('exit', () => Queue.offerUnsafe(said, { ended: 'it ended' }))
        worker.unref()

        return worker
      }),
      worker => Effect.promise(() => worker.terminate()),
    )
    let tooLong = false
    const listen = Effect.timeoutOption(Queue.take(said), every + Duration.toMillis(options.silence ?? '2 minutes'))
    const next = Effect.flatMap(listen, heard => (Option.isSome(heard) ? Effect.succeed(heard) : listen))
    while (true) {
      const spoken = yield* next
      if (Option.isNone(spoken)) {
        // Said before the scope closes: ending the thread waits for the copy it may hang in.
        yield* Effect.logWarning(`the thread that copies the database's log stopped answering; the server ends it and then copies by itself`)
        return 'it stopped answering'
      }
      const heard = spoken.value
      if ('ended' in heard) return heard.ended
      const line = yield* decodeSaid(heard.message)
      if ('ready' in line) {
        yield* options.onReady
        yield* Effect.logInfo("the database's log is copied on a thread of its own")
        continue
      }
      if (line.millis >= 1_000) yield* Effect.logInfo(`copying the database's log took ${(line.millis / 1_000).toFixed(1)} s, on its own thread`)
      const long = line.log >= (options.pagesTooLong ?? pagesTooLong)
      if (long && !tooLong)
        yield* Effect.logWarning(
          `the database's log is ${megabytes(line.log, line.pageBytes)} long (${line.log} pages), ${megabytes(line.log - line.copied, line.pageBytes)} of it not copied yet: a read that stays open holds it back. It shrinks once that read ends; if it does not, end that read, which can be in another process.`,
        )
      tooLong = long
    }
  }).pipe(
    Effect.catch(error => Effect.succeed(`it said something nobody understands: ${error.message}`)),
    Effect.scoped,
    // Node throws where a thread cannot start.
    Effect.catchDefect(defect => Effect.succeed(`it failed: ${String(defect)}`)),
  )
