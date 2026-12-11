import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { runsGet } from '@maocode/runs'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber, FileSystem, Option, Path, Schedule, type Scope } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'
import { messagesOf, scratch, session, textOf, type Scratch } from './harness.ts'

/**
 * Claude Code's warm sessions (`agent-runtimes.claudeSessions`, plans/work/claude-runtime.md S8): one
 * `claude -p --input-format stream-json` per thread under its keeper, answering turn after turn on its stdin, reaped
 * when idle, and bounded only while idle. The recorded session (claude-live/two-turns.ndjson) proves two turns on one
 * process; the warm fake (fake-claude-warm.mjs, shaped after it) drives reaps, resumes and the idle cap.
 */
const timeout = 40_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** A `claude` shim for this scratch home: the fake it runs, with the files it reads and writes. */
const shim = (dirs: Scratch, fake: 'replay' | 'warm', environment: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const script =
      fake === 'replay'
        ? yield* path.fromFileUrl(new URL('./fixtures/claude-live/fake-claude.mjs', import.meta.url))
        : yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const file = path.join(path.dirname(dirs.home), 'claude')
    const exports = Object.entries(environment)
      .map(([name, value]) => `${name}='${value}' `)
      .join('')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec env ${exports}'${process.execPath}' '${script}' "$@"\n`)
    yield* fs.chmod(file, 0o755)
    return file
  })

const spawnsOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file).pipe(
      Effect.map(text => text.split('\n').filter(Boolean)),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )
  })

const turn = (threadId: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
    const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    return yield* kernel.invoke(runsGet, { runId: run.runId })
  })

/**
 * Stops every warm session this home still has once the case ends (golden rule 13): a warm keeper otherwise waits out its
 * idle time, minutes after the test.
 */
const reapedAtEnd = (home: string) =>
  Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const names = yield* sessionsOf(home)
      yield* Effect.forEach(
        names.map(name => name.slice(0, -'.json'.length)),
        runId => Effect.flatMap(KeeperClient.find({ home, runId }), record => (Option.isSome(record) ? KeeperClient.reap(record.value) : Effect.void)),
        { discard: true },
      )
    }).pipe(Effect.ignore),
  )

/** The keeper records of this home's warm sessions. */
const sessionsOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    return names.filter(name => name.startsWith('session-') && name.endsWith('.json'))
  })

describe('warm Claude Code sessions', () => {
  live('two turns on one thread are answered by one claude (recorded session)', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const capture = yield* path.fromFileUrl(new URL('./fixtures/claude-live/two-turns.ndjson', import.meta.url))
      const claude = yield* shim(dirs, 'replay', { FAKE_CLAUDE_CAPTURE: capture, FAKE_CLI_SPAWNS: spawns })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'warm' })
          const first = yield* turn(thread.id, 'first message')
          assert.strictEqual(first.state, 'completed', first.reason ?? '')
          const second = yield* turn(thread.id, 'second message')
          assert.strictEqual(second.state, 'completed', second.reason ?? '')
          const text = textOf(yield* messagesOf(thread.id))
          assert.include(text, 'echo: first message')
          assert.include(text, 'echo: second message')
        }),
      )
      assert.lengthOf(yield* spawnsOf(spawns), 1, 'one claude answered both turns')
    }),
  )

  live('an idle session is reaped, and the next turn starts a claude that resumes the session', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true, claudeIdleMs: 200 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'reaped' })
          assert.strictEqual((yield* turn(thread.id, 'before the reap')).state, 'completed')
          yield* sessionsOf(dirs.home).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: names => names.length === 0 }),
            Effect.timeout('15 seconds'),
          )
          assert.strictEqual((yield* turn(thread.id, 'after the reap')).state, 'completed')
        }),
      )
      const started = yield* spawnsOf(spawns)
      assert.lengthOf(started, 2)
      assert.include(started[1] ?? '', '--resume warm-1', 'the new claude resumes the reaped session')
    }),
  )

  live('over the warm-idle cap the least recently used idle session stops before a new one starts', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true, maxWarmIdleSessions: 1 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const a = yield* kernel.invoke(threadsCreate, { title: 'a' })
          const b = yield* kernel.invoke(threadsCreate, { title: 'b' })
          assert.strictEqual((yield* turn(a.id, 'on a')).state, 'completed')
          assert.lengthOf(yield* sessionsOf(dirs.home), 1, "a's session stays warm")
          assert.strictEqual((yield* turn(b.id, 'on b')).state, 'completed')
          assert.lengthOf(yield* sessionsOf(dirs.home), 1, "a's idle session stopped for b's")
        }),
      )
      assert.lengthOf(yield* spawnsOf(spawns), 2)
    }),
  )

  live('running turns over the warm-idle cap are never refused or queued', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const gate = path.join(path.dirname(dirs.home), 'gate')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns, FAKE_WARM_GATE: gate })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true, maxWarmIdleSessions: 1 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threads = yield* Effect.forEach(['a', 'b', 'c'], title => kernel.invoke(threadsCreate, { title }))
          const runs = yield* Effect.forEach(threads, thread => Effect.forkChild(turn(thread.id, `hold ${thread.title}`)))
          // Every turn's claude started while the others still run: the cap held none of them back.
          yield* spawnsOf(spawns).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: started => started.length === 3 }),
            Effect.timeout('15 seconds'),
          )
          yield* fs.writeFileString(gate, '')
          const settled = yield* Effect.forEach(runs, run => Fiber.await(run))
          assert.deepStrictEqual(
            settled.map(exit => (exit._tag === 'Success' ? exit.value.state : 'failed')),
            ['completed', 'completed', 'completed'],
          )
        }),
      )
    }),
  )
})
