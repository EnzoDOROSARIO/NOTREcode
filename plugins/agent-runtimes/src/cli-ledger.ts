import { Host } from '@notrecode/host'
import { Context, Effect, FileSystem, Option, Path, Queue, Schema, type Scope } from 'effect'

/**
 * Where the CLI processes this installation starts are written down: `<home>/agent-runtimes/processes`. A reference
 * whose default writes nothing, so a runtime nobody configured (a test, a third-party boot) behaves as before; the
 * built-in entry provides the installation home.
 */
export const CliLedger = Context.Reference<{ readonly home: string | null }>('@notrecode/agent-runtimes/CliLedger', { defaultValue: () => ({ home: null }) })

/** One CLI process group a turn started, and the server process that owns it. */
const Entry = Schema.Struct({ pid: Schema.Int, owner: Schema.Int, runtime: Schema.String, runId: Schema.String })
const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(Entry))
const encodeEntry = Schema.encodeSync(Schema.fromJsonString(Entry))

type Write = { readonly _tag: 'record'; readonly pid: number; readonly runId: string } | { readonly _tag: 'forget'; readonly pid: number }

interface CliLedgerWriter {
  /** Writes the process group down as this server's own, before it can outlive a crash. */
  readonly record: (pid: number, runId: string) => void
  /** Drops it once its process scope closed, however the turn ended. */
  readonly forget: (pid: number) => void
}

const noLedger: CliLedgerWriter = { record: () => {}, forget: () => {} }

/**
 * Golden rule 13: after a SIGKILL of `notre serve` a `codex exec` turn kept running with parent 1. Each CLI a turn starts is
 * spawned as its own process group and written down here with the server pid that owns it. At start, a runtime takes
 * down every group of its own whose owner is gone (SIGTERM to the group) and drops the entry; an entry whose owner still
 * runs is left alone, because it is another live server's turn, or this process's previous generation during a reload.
 */
export const makeCliLedger = Effect.fn('agent cli ledger open')(function* (options: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly runtime: string
  readonly scope: Scope.Scope
}) {
  const { fs, path, runtime } = options
  const ledger = yield* CliLedger
  if (ledger.home === null) return noLedger
  const host = yield* Host
  const directory = path.join(ledger.home, 'agent-runtimes', 'processes')
  const fileOf = (pid: number) => path.join(directory, `${runtime}-${pid}.json`)

  const reap = Effect.gen(function* () {
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    let stopped = 0
    for (const name of names.filter(each => each.startsWith(`${runtime}-`) && each.endsWith('.json'))) {
      const file = path.join(directory, name)
      const entry = decodeEntry(yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => '')))
      if (Option.isSome(entry) && (yield* host.isAlive(entry.value.owner))) continue
      if (Option.isSome(entry) && (yield* host.isGroupAlive(entry.value.pid))) {
        yield* host.signalGroup({ pid: entry.value.pid, signal: 'SIGTERM' }).pipe(Effect.ignore)
        stopped += 1
      }
      yield* fs.remove(file).pipe(Effect.ignore)
    }
    if (stopped > 0) yield* Effect.logWarning('stopped external agent CLIs a previous server left running', { runtime, stopped })
  }).pipe(Effect.withSpan('agent cli reap', { attributes: { runtime } }))
  yield* reap

  // Spawning registers synchronously; the writes drain in order on one fiber, so a forget never overtakes its record.
  const writes = yield* Queue.unbounded<Write>()
  const apply = (write: Write) =>
    write._tag === 'record'
      ? fs
          .makeDirectory(directory, { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(fileOf(write.pid), encodeEntry({ pid: write.pid, owner: host.pid, runtime, runId: write.runId }))))
      : fs.remove(fileOf(write.pid))
  yield* Effect.forkIn(Effect.forever(Effect.flatMap(Queue.take(writes), write => Effect.ignore(apply(write)))), options.scope)

  const writer: CliLedgerWriter = {
    record: (pid, runId) => void Queue.offerUnsafe(writes, { _tag: 'record', pid, runId }),
    forget: pid => void Queue.offerUnsafe(writes, { _tag: 'forget', pid }),
  }
  return writer
})
