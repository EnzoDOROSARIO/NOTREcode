import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { type GateRecord, Gates } from './gates.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * `node tooling/land-queue/gates-main.ts <command>` — the landing gates' store:
 *
 *   record --line <VERDICT line> --file <gates.jsonl> [--members a,b] [--gates-dir <dir>] [--at <time>] [--tail-file <path>]
 *       append the gate's record; prints the SLOW note when the gate took over 1.5x the 7-day median, else nothing.
 *       `--tail-file` is the failing log's kept output (the lander writes the last 40 lines): `tail` in the record.
 *   backfill --log <land-queue.log> --file <gates.jsonl>
 *       write every gate the log's VERDICT lines carry, before the file's own records (idempotent: replaces old backfill)
 *   stats --file <gates.jsonl> [--days 7] [--json]
 *       p50/p90 per task, the full-run rate and its reasons, regressions and slow gates
 */

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

const Selection = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Full'), reason: Schema.String, paths: Schema.Array(Schema.String) }),
  Schema.Struct({
    _tag: Schema.Literal('Selected'),
    files: Schema.Array(Schema.String),
    added: Schema.optionalKey(Schema.Array(Schema.String)),
    fallbacks: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
])

const now = () => {
  const date = new Date()
  const two = (value: number) => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

/** What the gate directory knows beyond the verdict's words: every path the selection named, and its fallbacks. */
const enrich = Effect.fn('gate record enrich')(function* (record: GateRecord, directory: string | undefined) {
  if (directory === undefined) return record
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* Effect.option(fs.readFileString(path.join(directory, 'select.json')))

  const selection = Option.flatMap(text, Schema.decodeUnknownOption(Schema.fromJsonString(Selection)))
  if (Option.isNone(selection)) return record
  const value = selection.value
  if (value._tag === 'Full') return { ...record, reason: value.reason, reasonPaths: [...value.paths] }
  return { ...record, selectedFiles: value.files.length, added: [...(value.added ?? record.added)], fallbacks: [...(value.fallbacks ?? [])] }
})

const readFile = (fs: FileSystem.FileSystem, file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = yield* (yield* Stdio.Stdio).args
  const [command] = args
  const file = flag(args, 'file')
  if (file === undefined) return yield* Effect.die('gates-main: --file <gates.jsonl> is required')
  if (command === 'record') {
    const line = flag(args, 'line') ?? ''
    const parsed = Gates.parseVerdict({ line, at: flag(args, 'at') ?? now(), source: 'lander' })
    if (Option.isNone(parsed)) return yield* Console.error(`gates-main: no gate in the verdict line: ${line.slice(0, 120)}`)
    const members = (flag(args, 'members') ?? '').split(',').filter(member => member !== '')
    const tailFile = flag(args, 'tail-file')
    const tail = tailFile === undefined ? null : yield* readFile(fs, tailFile).pipe(Effect.map(text => (text === '' ? null : text)))
    const record = yield* enrich({ ...parsed.value, tail, lines: members.length === 0 ? parsed.value.lines : members }, flag(args, 'gates-dir'))
    const slow = Gates.slowness({ record, history: Gates.readRecords(yield* readFile(fs, file)) })
    const final = { ...record, slow }
    // Appended, never rewritten: the file is the lander's history.
    yield* fs.writeFileString(file, `${Gates.encodeRecord(final)}\n`, { flag: 'a' })
    if (slow !== null) yield* Console.log(Gates.slowNote(slow))
    return
  }
  if (command === 'backfill') {
    const log = flag(args, 'log')
    if (log === undefined) return yield* Effect.die('gates-main backfill: --log <land-queue.log> is required')
    const old = Gates.backfill(yield* fs.readFileString(log))
    const own = Gates.readRecords(yield* readFile(fs, file)).filter(record => record.source !== 'backfill')
    const firstOwn = own[0]?.at
    // A gate the lander already recorded itself is not backfilled twice.
    const kept = old.filter(record => firstOwn === undefined || record.at < firstOwn)
    yield* fs.writeFileString(file, [...kept, ...own].map(record => `${Gates.encodeRecord(record)}\n`).join(''))
    return yield* Console.log(`gates-main: ${String(kept.length)} gates backfilled, ${String(own.length)} recorded by the lander`)
  }
  if (command === 'stats') {
    const days = Number(flag(args, 'days') ?? 7)
    const summary = Gates.stats({ records: Gates.readRecords(yield* readFile(fs, file)), now: WallClock.currentTimeMillis(), days })
    return yield* Console.log(args.includes('--json') ? JSON.stringify(summary) : Gates.formatStats(summary, days))
  }
  return yield* Effect.die('usage: gates-main.ts record|backfill|stats --file <gates.jsonl> …')
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
