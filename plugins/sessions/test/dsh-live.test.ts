import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { type Message, type MessagesEvent, messagesList, messagesWatch, threadsGet } from '@notrecode/threads/contracts'
import { threadsSee, threadsSeen } from '@notrecode/threads/seen'
import { Effect, Exit, FileSystem, Path, Queue, type Scope, Stream } from 'effect'
import { type DshSession, sessionsDshGet, sessionsDshList, sessionsDshWatch } from '../src/contracts.ts'
import { zstdFrames } from '../src/dsh/frames.ts'
import { decodeFrames, messagesOf } from '../src/dsh/log.ts'
import { dshLivePlugin } from '../src/index.ts'
import { compressedLog, concat, line, rawFrame, turnTwo, writeDshHome } from './dsh-fixtures.ts'

const alice = human('alice')
const thread = 'dsh:session-fixture-1'
const authors = {
  me: { id: alice.participant.id, kind: 'human' as const, installation: null },
  agent: { id: 'agent:dsh', kind: 'agent' as const, installation: null },
  relay: { id: 'agent:dsh-relay', kind: 'agent' as const, installation: null },
}

/** A message's shape as one line: seq, author, then each part's tag (an extension by kind). */
const shape = (message: Message): string =>
  `${message.seq} ${message.author.id} ${message.parts.map(part => (part._tag === 'Extension' ? part.kind : part._tag)).join(',')}`

/** A fake home with DSH's files, and a kernel with threads and the live view (on unless `enabled: false`). */
const withDsh = <A, E>(
  use: (input: {
    readonly kernel: KernelShape
    readonly home: string
    readonly log: string
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
  options: { readonly enabled?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'dsh-live-' })
    const home = path.join(root, 'home')
    const { log } = yield* writeDshHome(home)
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, dshLivePlugin({ home, dshLive: options.enabled !== false }, { coalesceMillis: 10 })])
      return yield* use({ kernel, home, log }).pipe(withInvocation(alice))
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'notre.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('DSH session log', () => {
  it('finds each appended frame from its headers alone; a frame still being written ends the walk', () => {
    const whole = zstdFrames(compressedLog)
    assert.strictEqual(whole.frames.length, 3)
    assert.strictEqual(whole.complete, compressedLog.length)
    const cut = zstdFrames(compressedLog.subarray(0, compressedLog.length - 5))
    assert.strictEqual(cut.frames.length, 2)
    assert.strictEqual(cut.complete, whole.frames[2]?.[0])
    const raw = concat([compressedLog, rawFrame('{"type":"turn/end"}\n')])
    assert.strictEqual(zstdFrames(raw).frames.length, 4)
  })

  it('draws prompts, steps (reasoning, text, calls), results, relays and compactions; leaves injected context and bookkeeping out', () => {
    const bytes = concat([compressedLog, rawFrame(turnTwo.join(''))])
    const messages = messagesOf({ thread, authors, lines: decodeFrames(bytes, zstdFrames(bytes).frames) })
    assert.deepStrictEqual(messages.map(shape), [
      '3 alice Text',
      '4 agent:dsh agent.step,agent.reasoning,Text,ToolCall',
      '6 agent:dsh agent.step,ToolResult',
      '8 agent:dsh agent.step,Text',
      '11 agent:dsh-relay Text',
      '12 alice Text',
      '13 agent:dsh agent.step,Text',
      '14 agent:dsh agent.compaction',
    ])
    const [prompt, step] = messages
    assert.notInclude(JSON.stringify(prompt?.parts), 'sk-abcdef0123456789abcdef', 'a token in a prompt is redacted')
    assert.deepStrictEqual(step?.parts[0], { _tag: 'Extension', kind: 'agent.step', data: { runId: 'dsh-turn-1', step: 1 } })
    assert.deepStrictEqual(step?.parts[3], { _tag: 'ToolCall', callId: 'call-1', tool: 'bash', input: { command: 'ls' } })
    assert.deepStrictEqual(messages[2]?.parts[1], { _tag: 'ToolResult', callId: 'call-1', output: 'a.ts\nb.ts', isError: false })
  })
})

describe('DSH sessions as read-only threads', () => {
  it.effect('is off by default: nothing is listed and a dsh: thread is no thread', () =>
    withDsh(
      ({ kernel }) =>
        Effect.gen(function* () {
          const listed = yield* Effect.exit(kernel.invoke(sessionsDshList, {}))
          assert.isTrue(Exit.isFailure(listed) && JSON.stringify(listed.cause).includes('DshLiveDisabled'))
          const page = yield* Effect.flip(kernel.invoke(messagesList, { thread }))
          assert.strictEqual(page._tag, 'ThreadNotFound')
        }),
      { enabled: false },
    ),
  )

  it.effect('lists DSH’s threads newest first, not its subagents, each with its folder, state and DSH link', () =>
    withDsh(({ kernel }) =>
      Effect.gen(function* () {
        const { sessions } = yield* kernel.invoke(sessionsDshList, {})
        assert.deepStrictEqual(
          sessions.map(session => [session.thread, session.title, session.cwd, session.working]),
          [
            ['dsh:session-fixture-1', 'List the files', '/work/harness', true],
            ['dsh:session-fixture-2', 'List the files…', '/work/docs', false],
          ],
        )
        assert.strictEqual(sessions[0]?.link, 'http://127.0.0.1:3080/?thread=session-fixture-1')
        const one = yield* kernel.invoke(sessionsDshGet, { thread })
        assert.strictEqual(one.title, 'List the files')
      }),
    ),
  )

  it.effect('answers threads.get and pages messages.list from DSH’s log; an id that is not a session id is not read', () =>
    withDsh(({ kernel }) =>
      Effect.gen(function* () {
        const opened = yield* kernel.invoke(threadsGet, { thread })
        assert.deepInclude(opened, { id: thread, title: 'List the files', archivedAt: null })
        const newest = yield* kernel.invoke(messagesList, { thread, order: 'desc', limit: 2 })
        assert.deepStrictEqual(
          newest.messages.map(message => message.seq),
          [8, 6],
        )
        const older = yield* kernel.invoke(messagesList, { thread, order: 'desc', limit: 2, cursor: newest.next ?? 0 })
        assert.deepStrictEqual(
          older.messages.map(message => message.seq),
          [4, 3],
        )
        assert.isNull(older.next)
        const escape = yield* Effect.flip(kernel.invoke(threadsGet, { thread: 'dsh:../../etc/passwd' }))
        assert.strictEqual(escape._tag, 'ThreadNotFound')
      }),
    ),
  )

  it.effect('answers threads.seen and threads.see for a read-only DSH thread so its view stops retrying ThreadNotFound', () =>
    withDsh(({ kernel }) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* kernel.invoke(threadsSeen, { thread }), { thread, seq: 0, at: null })
        assert.deepStrictEqual(yield* kernel.invoke(threadsSee, { thread, seq: 8 }), { thread, seq: 8, at: null })
        const missing = yield* Effect.flip(kernel.invoke(threadsSee, { thread: 'missing-thread', seq: 1 }))
        assert.strictEqual(missing._tag, 'ThreadNotFound', 'a thread that is neither DSH nor local still fails')
      }),
    ),
  )

  it.live('follows the session list: a session DSH starts shows up once its file is written', () =>
    withDsh(({ kernel, home }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const lists = yield* Queue.unbounded<ReadonlyArray<DshSession>>()
        yield* kernel.stream(sessionsDshWatch, {}).pipe(
          Stream.runForEach(answer => Queue.offer(lists, answer.sessions)),
          Effect.forkScoped,
        )
        const first = yield* Queue.take(lists)
        assert.strictEqual(first.length, 2)
        const started = path.join(home, '.dsh', 'storages', 'session_projcache', 'sessions', 'session-fixture-3.json')
        yield* fs.writeFileString(
          started,
          JSON.stringify({ record: { identity: { createdAt: 1_764_000_200_000, cwd: '/work/new' }, rows: { title: { val: 'Started just now' } } } }),
        )
        const next = yield* Queue.take(lists)
        assert.strictEqual(next[0]?.title, 'Started just now')
      }),
    ),
  )

  it.live('follows the log as DSH appends: the newest page, then each new message once, a half-written frame only when whole', () =>
    withDsh(({ kernel, log }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const before = yield* fs.readDirectory(path.dirname(log))
        const events = yield* Queue.unbounded<MessagesEvent>()
        yield* kernel.stream(messagesWatch, { thread, tail: 3 }).pipe(
          Stream.runForEach(event => Queue.offer(events, event)),
          Effect.forkScoped,
        )
        const snapshot = yield* Queue.take(events)
        assert.strictEqual(snapshot._tag, 'Snapshot')
        if (snapshot._tag !== 'Snapshot') return
        assert.deepStrictEqual(
          snapshot.messages.map(message => message.seq),
          [4, 6, 8],
        )
        assert.strictEqual(snapshot.earlier, 4)
        const append = (bytes: Uint8Array) => fs.writeFile(log, bytes, { flag: 'a' })
        yield* append(rawFrame(turnTwo.join('')))
        const seqs: Array<number> = []
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the deltas arrive in order
        while (seqs.length < 4) {
          const event = yield* Queue.take(events)
          if (event._tag === 'Delta') seqs.push(event.message.seq)
        }
        assert.deepStrictEqual(seqs, [11, 12, 13, 14])
        const next = rawFrame(
          line({ type: 'user/message', seq: 15, time: 1_764_000_020_000, data: { content: [{ type: 'text', text: 'Thanks' }], source: { kind: 'user' } } }),
        )
        yield* append(next.subarray(0, 10))
        yield* append(next.subarray(10))
        const last = yield* Queue.take(events)
        assert.deepStrictEqual(last._tag === 'Delta' ? [last.message.seq, last.cursor] : [], [15, 15])
        assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(log)), before, 'nothing is written beside DSH’s log')
      }),
    ),
  )
})
