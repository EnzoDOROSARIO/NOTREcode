import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { MemoryPrompt } from '../src/memory.ts'
import { mentionsForMessage } from '../src/mentions.ts'
import { PromptPrefix } from '../src/prompt-prefix.ts'

const memory = (text: string): MemoryPrompt => ({ text, notes: 1, bytes: text.length, truncated: false })

const current = (agent: string, memoryText = 'note') => ({ agent, instructions: [], memory: memory(memoryText) })

/** One frozen-prefix reading: the thread's system prompt key, run on the in-process or a SQLite store. */
const read = (
  prefixes: ReturnType<typeof PromptPrefix.frozen>,
  input: {
    readonly threadId: string
    readonly agentId?: string
    readonly preset?: string | undefined
    readonly mode?: 'build' | 'plan'
    readonly current?: ReturnType<typeof current>
  },
) =>
  Effect.runSync(
    prefixes.system({
      threadId: input.threadId,
      agentId: input.agentId ?? 'agent',
      preset: input.preset,
      mode: input.mode ?? 'build',
      current: input.current ?? current(input.threadId),
    }),
  )

describe('frozen prompt prefixes', () => {
  it.effect('a thread is minted once and reused verbatim, even when the live pieces change', () =>
    Effect.sync(() => {
      const prefixes = PromptPrefix.frozen()
      const first = read(prefixes, { threadId: 'a' })
      const second = read(prefixes, { threadId: 'a', current: current('changed agent', 'changed note') })
      assert.strictEqual(first.agent, 'a')
      assert.strictEqual(second.agent, 'a', 'the frozen agent prompt keeps its bytes')
      assert.strictEqual(second.memory?.text, 'note', 'the frozen memory digest keeps its bytes')
    }),
  )

  it.effect('a preset or mode switch on the same thread has its own frozen prompt', () =>
    Effect.sync(() => {
      const prefixes = PromptPrefix.frozen()
      assert.strictEqual(read(prefixes, { threadId: 'a', preset: 'scribe' }).memory?.text, 'note')
      assert.strictEqual(read(prefixes, { threadId: 'a', preset: 'scribe', current: current('x', 'changed') }).memory?.text, 'note')
      assert.strictEqual(read(prefixes, { threadId: 'a', preset: 'reviewer', current: current('x', 'reviewer') }).memory?.text, 'reviewer')
      assert.strictEqual(read(prefixes, { threadId: 'a', current: current('x', 'shared') }).memory?.text, 'shared')
      assert.strictEqual(read(prefixes, { threadId: 'a', mode: 'plan', current: current('x', 'plan') }).memory?.text, 'plan')
    }),
  )

  it.effect('keeps at most `capacity` threads, dropping the one prompted longest ago', () =>
    Effect.sync(() => {
      const prefixes = PromptPrefix.frozen({ capacity: 2 })
      read(prefixes, { threadId: 'a' })
      read(prefixes, { threadId: 'b' })
      // A hit moves `a` to the end, so `b` is the one that falls out.
      read(prefixes, { threadId: 'a' })
      read(prefixes, { threadId: 'c' })
      assert.strictEqual(read(prefixes, { threadId: 'a', current: current('fresh-a') }).agent, 'a')
      assert.strictEqual(read(prefixes, { threadId: 'b', current: current('fresh-b') }).agent, 'fresh-b')
    }),
  )

  it.live('a second process reads the stored frozen prompt, so a serve restart keeps the prefix bytes', () =>
    Effect.gen(function* () {
      yield* PromptPrefix.migrate()
      const first = PromptPrefix.frozen()
      const second = PromptPrefix.frozen()
      const minted = yield* first.system({ threadId: 't', agentId: 'agent', mode: 'build', current: current('original') })
      const reread = yield* second.system({ threadId: 't', agentId: 'agent', mode: 'build', current: current('edited while down') })
      assert.strictEqual(minted.agent, 'original')
      assert.strictEqual(reread.agent, 'original', 'a fresh process serves the stored bytes, not the edited live prompt')
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
  )
})

describe('prompt prefix migrations', () => {
  it.live('create the frozen prompt and mention snapshot tables when a SQL client is provided', () =>
    Effect.gen(function* () {
      yield* PromptPrefix.migrate()
      const sql = yield* SqlClient.SqlClient
      const tables = yield* sql<{
        readonly name: string
      }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('prompt_prefixes', 'prompt_mention_snapshots') ORDER BY name`
      assert.deepStrictEqual(
        tables.map(row => row.name),
        ['prompt_mention_snapshots', 'prompt_prefixes'],
      )
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
  )
})

describe('mention snapshots', () => {
  // Opening a thread of 10,000 messages wrote 18 MB: one commit per message, for blocks that were all empty.
  it.live('stores a row for the message that mentions something and none for the others', () =>
    Effect.gen(function* () {
      yield* PromptPrefix.migrate()
      const kernel = yield* makeKernel([])
      const read = (messageId: string, text: string) => mentionsForMessage({ threadId: 't', messageId, text }).pipe(Effect.provideService(Kernel, kernel))
      assert.strictEqual(yield* read('plain', 'mail me at a@b.c'), '')
      assert.strictEqual(yield* read('other-kind', 'see @note:x'), '')
      assert.include(yield* read('mentions', 'read @file:src/main.ts'), '@file:src/main.ts')
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql<{ readonly message_id: string }>`SELECT message_id FROM prompt_mention_snapshots ORDER BY message_id`
      assert.deepStrictEqual(
        rows.map(row => row.message_id),
        ['mentions'],
      )
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
  )

  // Every step asks for every message again: a span each was 69% of the spans the owner's server stored (2026-12-24).
  it.live('opens a span for the message it has to resolve, and none for the others or the next step', () =>
    Effect.gen(function* () {
      yield* PromptPrefix.migrate()
      const kernel = yield* makeKernel([])
      const opened: Array<string> = []
      const tracer = Tracer.make({
        span: options => {
          opened.push(options.name)
          return new Tracer.NativeSpan(options)
        },
      })
      const step = Effect.forEach(
        [
          { messageId: 'span-plain', text: 'fix the parser' },
          { messageId: 'span-mentions', text: 'read @file:src/main.ts' },
        ],
        message => mentionsForMessage({ threadId: 't', ...message }),
      ).pipe(Effect.provideService(Kernel, kernel), Effect.withTracer(tracer))
      yield* step
      yield* step
      assert.strictEqual(opened.filter(name => name === 'mentions for message').length, 1)
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
  )
})
