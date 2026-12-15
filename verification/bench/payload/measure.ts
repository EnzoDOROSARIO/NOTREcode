import * as NodeServices from '@effect/platform-node/NodeServices'
import type { Message } from '../../../plugins/threads/src/contracts.ts'
import { Console, Effect, FileSystem, Path, Stdio } from 'effect'
import { type Candidate, type Codec, type Shape, Wire } from './wire.ts'

/**
 * One candidate, one process: the child `node.ts` spawns so that a peak RSS belongs to this candidate alone.
 * Prints one JSON line.
 *
 *   node verification/bench/payload/measure.ts <fixture> <shape> <codec> [rounds]
 */

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].toSorted((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  // SAFETY: `node.ts` spawns this script with those four arguments, in that order and of those types.
  const [fixture, shape, codec, rounds = '5'] = args as [string, Shape, Codec, string?]
  // SAFETY: the fixture is the JSON `transcripts.ts` wrote, and `threads.import` validates it before a benchmark uses it.
  const document = JSON.parse(yield* fs.readFileString(path.resolve(fixture!))) as {
    readonly thread: { readonly id: string }
    readonly messages: ReadonlyArray<Message>
  }
  const candidate: Candidate = { shape: shape!, codec: codec! }
  let peak = 0
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss)
  }, 4)
  const encodeMs: Array<number> = []
  const decodeMs: Array<number> = []
  let bytes = 0
  let decoded = { messages: 0, heads: 0 }
  try {
    for (let round = 0; round < Number(rounds); round++) {
      const started = performance.now()
      const encoded = yield* Effect.promise(() => Wire.encode(candidate, document.thread.id, document.messages))
      encodeMs.push(performance.now() - started)
      bytes = encoded.length
      const readStarted = performance.now()
      const result = yield* Effect.promise(() => Wire.decode(candidate, encoded))
      decodeMs.push(performance.now() - readStarted)
      decoded = { messages: result.messages.length, heads: result.heads.length }
    }
  } finally {
    clearInterval(sampler)
  }
  yield* Console.log(
    JSON.stringify({
      shape: candidate.shape,
      codec: candidate.codec,
      messages: document.messages.length,
      bytes,
      encodeMs: Math.round(median(encodeMs) * 100) / 100,
      decodeMs: Math.round(median(decodeMs) * 100) / 100,
      peakRssBytes: Math.max(peak, process.memoryUsage().rss),
      decoded,
    }),
  )
})

await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
