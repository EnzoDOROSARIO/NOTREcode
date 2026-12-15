import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Fiber, FileSystem, Path, PlatformError, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { Message } from '../../../plugins/threads/src/contracts.ts'
import { type Codec, type Shape, Wire } from './wire.ts'

/**
 * What one `messages.watch` snapshot of a long thread costs, for every shape and codec a browser could use, plus the
 * codecs a server could use over HTTP (`gzip`, `brotli`, `zstd`, through their CLIs, levels included).
 *
 *   node verification/bench/payload/transcripts.ts                     # build the fixture once
 *   node verification/bench/payload/node.ts [--fixture verification/bench/payload/.cache/thread-10000.json] [--rounds 5] [--json]
 *
 * Each candidate runs in its own process (`measure.ts`) so its peak RSS is its own. Bytes are the frame on the wire;
 * encode is the server's side, decode the browser's. A bench, not a test: it never asserts on time.
 */

interface Row {
  readonly shape: string
  readonly codec: string
  readonly bytes: number
  readonly encodeMs: number
  readonly decodeMs: number
  readonly peakRssBytes: number
  readonly decoded: { readonly messages: number; readonly heads: number }
}

interface Options {
  readonly fixture: string
  readonly rounds: number
  readonly json: boolean
}

const parse = (args: ReadonlyArray<string>): Options => {
  const flag = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  return {
    fixture: flag('--fixture') ?? 'verification/bench/payload/.cache/thread-10000.json',
    rounds: Number(flag('--rounds') ?? 5),
    json: args.includes('--json'),
  }
}

const candidates: ReadonlyArray<{ readonly shape: Shape; readonly codec: Codec }> = [
  { shape: 'json', codec: 'identity' },
  { shape: 'json', codec: 'deflate-raw' },
  { shape: 'json', codec: 'gzip' },
  { shape: 'columnar', codec: 'identity' },
  { shape: 'columnar', codec: 'gzip' },
  { shape: 'previews', codec: 'identity' },
  { shape: 'previews', codec: 'gzip' },
  { shape: 'page', codec: 'identity' },
  { shape: 'page', codec: 'gzip' },
  { shape: 'page-previews', codec: 'identity' },
  { shape: 'page-previews', codec: 'gzip' },
  { shape: 'resume', codec: 'identity' },
]

/** `name:args`: a CLI codec over the baseline frame, which is what a server could send with `Content-Encoding`. */
const cliCodecs: ReadonlyArray<{ readonly name: string; readonly compress: ReadonlyArray<string>; readonly decompress: ReadonlyArray<string> }> = [
  { name: 'gzip -1', compress: ['gzip', '-1', '-c'], decompress: ['gzip', '-d', '-c'] },
  { name: 'gzip -6', compress: ['gzip', '-6', '-c'], decompress: ['gzip', '-d', '-c'] },
  { name: 'gzip -9', compress: ['gzip', '-9', '-c'], decompress: ['gzip', '-d', '-c'] },
  { name: 'brotli -1', compress: ['brotli', '-q', '1', '-c'], decompress: ['brotli', '-d', '-c'] },
  { name: 'brotli -5', compress: ['brotli', '-q', '5', '-c'], decompress: ['brotli', '-d', '-c'] },
  { name: 'brotli -11', compress: ['brotli', '-q', '11', '-c'], decompress: ['brotli', '-d', '-c'] },
  { name: 'zstd -3', compress: ['zstd', '-3', '-c', '-q'], decompress: ['zstd', '-d', '-c', '-q'] },
  { name: 'zstd -19', compress: ['zstd', '-19', '-c', '-q'], decompress: ['zstd', '-d', '-c', '-q'] },
]

const human = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(2)} MB` : `${Math.round(bytes / 1024)} kB`)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const options = parse(yield* (yield* Stdio.Stdio).args)
  const fixture = path.resolve(options.fixture)
  // SAFETY: the fixture is the JSON `transcripts.ts` wrote, and `threads.import` validates it before a benchmark uses it.
  const document = JSON.parse(yield* fs.readFileString(fixture)) as { readonly thread: { readonly id: string }; readonly messages: ReadonlyArray<Message> }

  /** Runs a command with `input` on stdin, returning its stdout and how long it took. */
  const run = (command: ReadonlyArray<string>, input: Uint8Array) => {
    const started = performance.now()
    return Effect.gen(function* () {
      const child = yield* spawner.spawn(ChildProcess.make(command[0]!, command.slice(1), { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }))
      // The reader forks first: a 9 MB input would deadlock against a child whose 64 kB stdout buffer filled.
      const collector = yield* child.stdout.pipe(
        Stream.runFold(
          () => new Uint8Array(0),
          (into, chunk) => {
            const joined = new Uint8Array(into.length + chunk.length)
            joined.set(into)
            joined.set(chunk, into.length)
            return joined
          },
        ),
        Effect.forkScoped,
      )
      yield* child.stderr.pipe(Stream.decodeText, Stream.runDrain, Effect.ignore).pipe(Effect.forkScoped)
      yield* Stream.run(Stream.fromIterable([input]), child.stdin).pipe(Effect.ignore)
      const output = yield* Fiber.join(collector)
      const code = yield* child.exitCode

      return { output, code, ms: Math.round((performance.now() - started) * 100) / 100 }
    }).pipe(Effect.scoped)
  }

  const rows: Array<Row> = []
  for (const candidate of candidates) {
    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [path.join(import.meta.dirname, 'measure.ts'), fixture, candidate.shape, candidate.codec, String(options.rounds)], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        extendEnv: false,
      }),
    )
    // Stderr drains on its own fiber: a child that fills it would block before it prints its line.
    const errors: Array<string> = []
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.runForEach(line => Effect.sync(() => void errors.push(line))),
      Effect.forkScoped,
    )
    const text = yield* child.stdout.pipe(Stream.decodeText, Stream.mkString)
    const code = yield* child.exitCode
    if (code !== 0) return yield* Effect.die(new Error(`${candidate.shape}/${candidate.codec} exited ${code}: ${errors.join('')}`))
    rows.push(JSON.parse(text.trim()))
  }

  /** The baseline frame the CLI codecs compress: what the transport sends today, byte for byte. */
  const baseline = Wire.shapeBytes('json', document.thread.id, document.messages)
  /** What spawning a process costs here, subtracted from the CLI numbers: they include it, the in-process ones do not. */
  const spawnMs = (yield* run(['true'], new Uint8Array(0))).ms
  const codecs: Array<{ readonly name: string; readonly bytes: number; readonly compressMs: number; readonly decompressMs: number }> = []
  /** A codec whose CLI this host does not have: named, never silently dropped, because the table would hide the gap. */
  const skipped: Array<string> = []
  const optional = (command: ReadonlyArray<string>, input: Uint8Array) =>
    run(command, input).pipe(
      Effect.catchIf(
        (error): boolean => PlatformError.isPlatformError(error) && error.reason._tag === 'NotFound',
        () => Effect.succeed(undefined),
      ),
    )
  for (const codec of cliCodecs) {
    const once = yield* optional(codec.compress, baseline)
    const again = yield* optional(codec.compress, baseline)
    const back = once === undefined ? undefined : yield* optional(codec.decompress, once.output)
    if (once?.code !== 0 || again?.code !== 0 || back === undefined || back.code !== 0) {
      skipped.push(codec.name)
      continue
    }
    const round = (ms: number) => Math.round(Math.max(ms - spawnMs, 0) * 100) / 100
    codecs.push({ name: codec.name, bytes: again.output.length, compressMs: round(again.ms), decompressMs: round(back.ms) })
  }

  const baselineBytes = rows[0]?.bytes ?? 1
  const table = rows.map(row => ({
    candidate: `${row.shape}${row.codec === 'identity' ? '' : ` + ${row.codec}`}`,
    bytes: row.bytes,
    relative: `${((row.bytes / baselineBytes) * 100).toFixed(0)} %`,
    encodeMs: row.encodeMs,
    decodeMs: row.decodeMs,
    peakRss: human(row.peakRssBytes),
    draws: `${row.decoded.messages} bodies, ${row.decoded.heads} heads`,
  }))
  const cli = codecs.map(codec => ({
    candidate: `json + ${codec.name}`,
    bytes: codec.bytes,
    relative: `${((codec.bytes / baselineBytes) * 100).toFixed(1)} %`,
    compressMs: codec.compressMs,
    decompressMs: codec.decompressMs,
  }))

  if (options.json) {
    yield* Console.log(JSON.stringify({ messages: document.messages.length, baselineBytes, table, cli, skipped }))
    return
  }
  yield* Console.log(`${document.messages.length} messages, baseline frame ${human(baselineBytes)}`)
  yield* Console.log('\n| candidate | bytes | of baseline | encode ms | decode ms | peak RSS | draws |')
  yield* Console.log('| --- | --- | --- | --- | --- | --- | --- |')
  for (const row of table) {
    yield* Console.log(`| ${row.candidate} | ${human(row.bytes)} | ${row.relative} | ${row.encodeMs} | ${row.decodeMs} | ${row.peakRss} | ${row.draws} |`)
  }
  yield* Console.log(
    `\n| candidate | bytes | of baseline | compress ms | decompress ms |\n| (the CLI numbers had ${spawnMs} ms of process spawn subtracted) | | | | |`,
  )
  yield* Console.log('| --- | --- | --- | --- | --- |')
  for (const row of cli) {
    yield* Console.log(`| ${row.candidate} | ${human(row.bytes)} | ${row.relative} | ${row.compressMs} | ${row.decompressMs} |`)
  }
  if (skipped.length > 0) {
    yield* Console.log(
      `\nNot weighed, their CLI is not installed here: ${skipped.join(', ')}. \`brew install brotli zstd\` (or your distro's packages) fills those rows; every row above is unaffected.`,
    )
  }
})

await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))
