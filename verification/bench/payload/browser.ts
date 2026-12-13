import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium } from '@playwright/test'
import { Console, Effect, FileSystem, Path, Stdio } from 'effect'
import { rolldown } from 'rolldown'
import type { Message } from '../../../plugins/threads/src/contracts.ts'
import { type Codec, type Shape, Wire } from './wire.ts'

/**
 * The browser half: what a page pays for the same frame — decompress it, decode it with the transport's own decoder, then
 * draw the newest messages — in headless Chromium.
 *
 *   node verification/bench/payload/browser.ts [--fixture …] [--rounds 3] [--json]
 *
 * The page is `verification/bench/payload/page.ts`, bundled once with rolldown and loaded into one tab; every round re-sends the
 * candidate's bytes. A bench, not a test: it never asserts on time.
 */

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
    rounds: Number(flag('--rounds') ?? 3),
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

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].toSorted((left, right) => left - right)
  return Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) * 100) / 100
}

const human = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(2)} MB` : `${Math.round(bytes / 1024)} kB`)

interface Sample {
  readonly decodeMs: number
  readonly drawMs: number
  readonly paintMs: number
  readonly drawn: number
}

interface Row {
  readonly candidate: string
  readonly bytes: number
  readonly decodeMs: number
  readonly drawMs: number
  readonly paintMs: number
  readonly drawn: number
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const options = parse(yield* (yield* Stdio.Stdio).args)
  // SAFETY: the fixture is the JSON `transcripts.ts` wrote, and `threads.import` validates it before a benchmark uses it.
  const document = JSON.parse(yield* fs.readFileString(path.resolve(options.fixture))) as {
    readonly thread: { readonly id: string }
    readonly messages: ReadonlyArray<Message>
  }

  const bundle = yield* Effect.promise(async () => {
    const build = await rolldown({ input: path.join(import.meta.dirname, 'page.ts'), platform: 'browser', logLevel: 'silent' })
    const { output } = await build.generate({ format: 'iife' })
    return output.map(chunk => ('code' in chunk ? chunk.code : '')).join('\n')
  })
  const html = [
    '<!doctype html><meta charset="utf-8"><title>payload</title>',
    '<style>.row{display:flex;gap:8px;font:12px system-ui;padding:2px 0}</style>',
    '<div id="list"></div><script>',
    bundle,
    '</script>',
  ].join('')

  const rows: Array<Row> = []
  yield* Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch()),
        instance => Effect.promise(() => instance.close()),
      )
      const surface = yield* Effect.promise(() => browser.newPage())
      yield* Effect.promise(() => surface.setContent(html))
      for (const candidate of candidates) {
        const bytes = yield* Effect.promise(() => Wire.encode(candidate, document.thread.id, document.messages))
        const b64 = Buffer.from(bytes).toString('base64')
        const samples: Array<Sample> = []
        for (let round = 0; round < options.rounds; round++) {
          const sample = yield* Effect.promise(() =>
            surface.evaluate(input => window.measure(input), { b64, shape: candidate.shape, codec: candidate.codec, rounds: options.rounds }),
          )
          samples.push(sample)
        }
        rows.push({
          candidate: `${candidate.shape}${candidate.codec === 'identity' ? '' : ` + ${candidate.codec}`}`,
          bytes: bytes.length,
          decodeMs: median(samples.map(sample => sample.decodeMs)),
          drawMs: median(samples.map(sample => sample.drawMs)),
          paintMs: median(samples.map(sample => sample.paintMs)),
          drawn: samples.at(-1)?.drawn ?? 0,
        })
      }
    }),
  )

  if (options.json) {
    yield* Console.log(JSON.stringify({ messages: document.messages.length, rows }))
    return
  }
  yield* Console.log(`headless Chromium, ${document.messages.length} messages, newest 100 rows drawn`)
  yield* Console.log('\n| candidate | bytes | decode ms | draw ms | first paint ms | drawn |')
  yield* Console.log('| --- | --- | --- | --- | --- | --- |')
  for (const row of rows) {
    yield* Console.log(`| ${row.candidate} | ${human(row.bytes)} | ${row.decodeMs} | ${row.drawMs} | ${row.paintMs} | ${row.drawn} |`)
  }
})

await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
