import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio } from 'effect'
import { Host } from '../../../packages/host/src/index.ts'
import type { MemoryPrompt } from '../../../plugins/agent-loop/src/memory.ts'
import { PromptPrefix } from '../../../plugins/agent-loop/src/prompt-prefix.ts'

/**
 * What the frozen prompt prefixes hold. A thread's memory digest (a few KB of notes) is frozen once per thread and
 * mode, inside its system prompt, so the bytes a provider cache keys on do not move mid-thread. Held without a bound, a
 * server keeps one digest per thread it ever prompted; bounded, it keeps the threads being prompted.
 *
 *   node --expose-gc verification/bench/perf-hunt/frozen-prefixes.ts [threads] [bytes]
 *
 * Prints the heap a cache of `threads` digests of `bytes` each retains, unbounded against `PromptPrefix.frozen()`. A
 * bench, not a test: it never asserts.
 */

const megabytes = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10

const heapAfterGc = Effect.gen(function* () {
  for (let attempt = 0; attempt < 4; attempt++) {
    globalThis.gc?.()
    yield* Effect.yieldNow
  }

  return megabytes((yield* (yield* Host).memory).heapUsed)
})

const digest = (bytes: number, seed: number): MemoryPrompt => ({
  text: `note ${seed}: `.padEnd(bytes, String(seed % 10)),
  notes: 8,
  bytes,
  truncated: false,
})

/** The map the frozen prefixes used before it was bounded: one entry per thread and agent, kept forever. */
const unbounded = (threads: number, bytes: number) => {
  const kept = new Map<string, { readonly epoch: number; readonly memory: MemoryPrompt }>()
  for (let index = 0; index < threads; index++) kept.set(`thread-${index}/agent-0`, { epoch: 0, memory: digest(bytes, index) })
  return kept
}

const bounded = (threads: number, bytes: number) => {
  const prefixes = PromptPrefix.frozen()
  for (let index = 0; index < threads; index++)
    Effect.runSync(
      prefixes.system({
        threadId: `thread-${index}`,
        agentId: 'agent-0',
        mode: 'build',
        // Only the digest differs between threads, so it is the whole cost of an entry.
        current: { agent: '', instructions: [], memory: digest(bytes, index) },
      }),
    )
  return prefixes
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const threads = Number(args[0] ?? 10_000)
  const bytes = Number(args[1] ?? 4_096)

  const before = yield* heapAfterGc
  const all = unbounded(threads, bytes)
  const withAll = yield* heapAfterGc
  const prefixes = bounded(threads, bytes)
  const withBoth = yield* heapAfterGc
  yield* Console.log(`${threads} threads, ${Math.round(bytes / 1024)} KB digest each, base heap ${before} MB`)
  yield* Console.log(`unbounded map: +${Math.round((withAll - before) * 10) / 10} MB (${((withAll - before) / threads) * 1024} KB per thread)`)
  yield* Console.log(`PromptPrefix.frozen(): +${Math.round((withBoth - withAll) * 10) / 10} MB for the same ${threads} threads`)
  // Keep both alive until the last sample, so neither is collected before it is measured.
  yield* Effect.sync(() => [all.size, prefixes !== undefined])
})

Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
