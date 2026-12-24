import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Exit, Fiber, Layer, Queue, Ref, Schedule, Schema, Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { type ConnectOptions, connect } from '../src/client.ts'
import { type AnswerStore, makeConditionalReads } from '../src/conditional-reads.ts'
import { type Authenticated, layerStaticTokens, type ProtocolRange, serve } from '../src/index.ts'
import { decodeServerFrame, encodeClientFrame } from '../src/protocol.ts'
import { makeReadLine } from '../src/read-line.ts'

/**
 * A page that opens sends a hundred reads. Joined, they leave as a few messages, one under way at a time, so the page of
 * messages somebody waits for is never behind them. The wire is read as text here: what left, in which message, when.
 */

const Key = Schema.Struct({ key: Schema.String })
class Refused extends Schema.TaggedError<Refused>()('Refused', { key: Schema.String }) {}

const side = defineOperation({ id: 'joined.side', kind: 'query', input: Key, output: Schema.String, error: Refused })
const page = defineOperation({ id: 'joined.page', kind: 'query', input: Key, output: Schema.String })
const change = defineOperation({ id: 'joined.change', kind: 'mutation', input: Key, output: Schema.String })
const feed = defineOperation({ id: 'joined.feed', kind: 'subscription', input: Key, output: Schema.String })
const operations = [side, page, change, feed]

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: { project: 'p1' } }

const Call = Schema.Struct({ _tag: Schema.String, id: Schema.String, operation: Schema.optional(Schema.String), input: Schema.optional(Key) })
const Sent = Schema.Struct({ ...Call.fields, id: Schema.optional(Schema.String), calls: Schema.optional(Schema.Array(Call)) })
type Sent = typeof Sent.Type
const decodeSent = Schema.decodeUnknownSync(Schema.fromJsonString(Sent))

/** `joined.side a+joined.feed b` for a joined message, `joined.page c` for a call on its own. */
const described = (sent: Sent) =>
  (sent.calls ?? [sent]).map(call => (call.operation === undefined ? call._tag : `${call.operation.slice('joined.'.length)} ${call.input?.key}`)).join('+')

/**
 * Real sockets whose outgoing frames the test reads. `answer` sees every frame the server sends and says whether the
 * client gets it, so a test can lose one.
 */
const watchedSockets = (options: { readonly sent: Array<{ readonly text: string; readonly frame: Sent }>; readonly answer: (text: string) => boolean }) =>
  Layer.effect(Socket.WebSocketConstructor)(
    Effect.map(Effect.service(Socket.WebSocketConstructor), make => (url: string): Socket.WebSocketLike => {
      const socket = make(url)
      const listeners = new Map<(event: Socket.WebSocketEvent) => void, (event: Socket.WebSocketEvent) => void>()
      return {
        get readyState() {
          return socket.readyState
        },
        addEventListener: (type, listener, listenerOptions) => {
          const heard = (event: Socket.WebSocketEvent) => {
            if (type !== 'message' || typeof event.data !== 'string' || options.answer(event.data)) listener(event)
          }
          listeners.set(listener, heard)
          socket.addEventListener(type, heard, listenerOptions)
        },
        removeEventListener: (type, listener) => socket.removeEventListener(type, listeners.get(listener) ?? listener),
        close: (code, reason) => socket.close(code, reason),
        send: data => {
          if (typeof data === 'string') options.sent.push({ text: data, frame: decodeSent(data) })
          socket.send(data)
        },
      }
    }),
  ).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))

interface Setup {
  readonly client?: Partial<ConnectOptions>
  readonly server?: { readonly protocol?: ProtocolRange; readonly maxFrameBytes?: number }
  /** Frames of this tag never reach the client. */
  readonly lost?: string
  readonly store?: AnswerStore
}

const start = (setup: Setup = {}) =>
  Effect.gen(function* () {
    /** Every call the server ran, in the order they started. */
    const ran = yield* Queue.unbounded<string>()
    const order: Array<string> = []
    const release = yield* Deferred.make<void>()
    const changes = yield* Ref.make(0)
    const started = (name: string) =>
      Effect.sync(() => {
        order.push(name)
      }).pipe(Effect.andThen(Queue.offer(ran, name)))
    const plugin = definePlugin({
      id: 'joined',
      version: '1.0.0',
      operations,
      setup: Effect.succeed([
        contribute(side).impl({
          name: 'impl',
          run: ({ key }) =>
            started(`side ${key}`).pipe(
              Effect.andThen(key.startsWith('held') ? Deferred.await(release) : Effect.void),
              Effect.andThen(key === 'refused' ? Effect.fail(new Refused({ key })) : Effect.succeed(`side of ${key}`)),
            ),
        }),
        contribute(page).impl({ name: 'impl', run: ({ key }) => Effect.as(started(`page ${key}`), `page of ${key}`) }),
        contribute(change).impl({
          name: 'impl',
          run: ({ key }) =>
            started(`change ${key}`).pipe(
              Effect.andThen(Ref.update(changes, count => count + 1)),
              Effect.andThen(key.startsWith('held') ? Deferred.await(release) : Effect.void),
              Effect.as(`changed ${key}`),
            ),
        }),
        contribute(feed).impl({
          name: 'impl',
          run: ({ key }) => Stream.unwrap(Effect.as(started(`feed ${key}`), Stream.concat(Stream.make(`feed of ${key}`), Stream.never))),
        }),
      ]),
    })
    const kernel = yield* makeKernel([plugin])
    const serving = (port: number) =>
      serve({ expose: operations.map(operation => operation.id), port, ...setup.server }).pipe(
        Effect.provideService(Kernel, kernel),
        Effect.provide(layerStaticTokens(new Map([['alice-token', alice]]))),
      )
    const firstServer = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(firstServer, Exit.void))
    const server = yield* serving(0).pipe(Scope.provide(firstServer))
    const sent: Array<{ readonly text: string; readonly frame: Sent }> = []
    const lose = { taken: setup.lost === 'Taken' }
    const sockets = watchedSockets({
      sent,
      answer: text => !(lose.taken && text.startsWith('{"_tag":"Taken"')),
    })
    const wrapped =
      setup.store === undefined ? sockets : makeConditionalReads({ revalidate: ['joined.side'], store: setup.store }).layer.pipe(Layer.provide(sockets))
    /** Every call the client was asked for and has handed to its line or its socket. */
    const asked = yield* Queue.unbounded<string>()
    const client = yield* connect(server.wsUrl, {
      token: 'alice-token',
      reconnect: Schedule.spaced('1 hour'),
      probe: {
        attach: () => frame => {
          if ('operation' in frame && typeof frame.operation === 'string') Queue.offerUnsafe(asked, frame.operation)
        },
        inspect: Effect.die('not inspected here'),
      },
      joinReads: { line: makeReadLine, exceptReads: ['joined.page'], grace: '1 minute' },
      ...setup.client,
    }).pipe(Effect.provide(wrapped))
    /** What left since the handshake, one entry per message. */
    const left = () => sent.slice(1).map(message => described(message.frame))
    /** Drops every connection, then serves again on the same port and has the client dial. */
    const restart = (between: Effect.Effect<unknown>) =>
      Effect.gen(function* () {
        yield* Scope.close(firstServer, Exit.void)
        yield* client.status.pipe(
          Stream.filter(status => status === 'reconnecting'),
          Stream.take(1),
          Stream.runDrain,
        )
        yield* between
        yield* serving(Number(new URL(server.url).port))
        yield* client.retryNow
      })
    const ask = (key: string) => Effect.forkChild(client.invoke(side, { key }), { startImmediately: true })

    return { client, server, order, ran, release, changes, sent, left, ask, asked, lose, restart }
  })

/** Waits until the server ran `count` more calls. */
const ranMore = (ran: Queue.Queue<string>, count: number) => Queue.takeN(ran, count)

const keys = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index}`)

describe('reads joined into one message at a time', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('a hundred reads asked at once leave as a few messages, and every one is answered', () =>
      Effect.gen(function* () {
        const t = yield* start()
        const answers = yield* Effect.forEach(keys('k', 100), key => t.client.invoke(side, { key }), { concurrency: 'unbounded' })
        assert.deepStrictEqual(
          answers,
          keys('k', 100).map(key => `side of ${key}`),
        )
        assert.isAtMost(t.left().length, 3, 'joined, not a message each')
        assert.deepStrictEqual(
          t.order,
          keys('k', 100).map(key => `side ${key}`),
          'started in the order they were asked',
        )
      }),
    )

    it.effect('a page of messages, and every change, leaves at once while a joined message is not taken yet', () =>
      Effect.gen(function* () {
        const t = yield* start({ lost: 'Taken' })
        yield* t.ask('first')
        yield* ranMore(t.ran, 1)
        // The line stands still: nothing says the first message was taken.
        const waiting = yield* t.ask('second')
        assert.strictEqual(yield* t.client.invoke(page, { key: 'p' }), 'page of p')
        assert.strictEqual(yield* t.client.invoke(change, { key: 'send' }), 'changed send')
        assert.strictEqual(yield* t.client.invokeById('joined.change', { key: 'stop' }), 'changed stop')
        assert.deepStrictEqual(t.left(), ['side first', 'page p', 'change send', 'change stop'])
        yield* Fiber.interrupt(waiting)
      }),
    )

    it.effect('a lost Taken holds the line for its grace only', () =>
      Effect.gen(function* () {
        const t = yield* start({ lost: 'Taken', client: { joinReads: { line: makeReadLine, exceptReads: [], grace: '20 millis' } } })
        assert.strictEqual(yield* t.client.invoke(side, { key: 'a' }), 'side of a')
        assert.strictEqual(yield* t.client.invoke(side, { key: 'b' }), 'side of b')
        assert.deepStrictEqual(t.left(), ['side a', 'side b'], 'each sent once')
      }),
    )

    it.effect('after a dropped connection the line goes on: unanswered reads are asked again, a change is not', () =>
      Effect.gen(function* () {
        const t = yield* start({ lost: 'Taken' })
        const underWay = yield* t.ask('held')
        yield* ranMore(t.ran, 1)
        const inLine = yield* t.ask('waiting')
        const changing = yield* Effect.forkChild(Effect.flip(t.client.invoke(change, { key: 'held' })), { startImmediately: true })
        yield* ranMore(t.ran, 1)
        assert.deepStrictEqual(t.left(), ['side held', 'change held'])

        yield* t.restart(
          Effect.andThen(
            Deferred.succeed(t.release, undefined),
            Effect.sync(() => (t.lose.taken = false)),
          ),
        )
        assert.strictEqual(yield* Fiber.join(underWay), 'side of held')
        assert.strictEqual(yield* Fiber.join(inLine), 'side of waiting')
        assert.strictEqual((yield* Fiber.join(changing))._tag, 'Disconnected', 'its caller is told; it may have run')
        assert.strictEqual(yield* t.client.invoke(side, { key: 'later' }), 'side of later')
        assert.strictEqual(yield* Ref.get(t.changes), 1)
        assert.lengthOf(
          t.order.filter(ran => ran === 'change held'),
          1,
        )
      }),
    )

    it.effect('the calls of one message are answered on their own: a refused, a slow and an unreadable one hold back nothing', () =>
      Effect.gen(function* () {
        const t = yield* start()
        // The first read leaves alone; what is asked while it is under way shares the next message.
        const first = yield* t.ask('first')
        const slow = yield* t.ask('held')
        const refused = yield* t.ask('refused')
        const quick = yield* t.ask('quick')
        assert.strictEqual(yield* Fiber.join(quick), 'side of quick')
        assert.deepInclude(yield* Effect.flip(Fiber.join(refused)), { _tag: 'Refused', key: 'refused' })
        assert.strictEqual(yield* Fiber.join(first), 'side of first')
        assert.deepStrictEqual(t.left(), ['side first', 'side held+side refused+side quick'])
        yield* Deferred.succeed(t.release, undefined)
        assert.strictEqual(yield* Fiber.join(slow), 'side of held')

        // Written by hand: the client never sends a call without its operation's input shape, or with no operation at all.
        const socket = yield* Socket.makeWebSocket(t.server.wsUrl)
        const pull = yield* Socket.readerString(socket)
        const writer = yield* socket.writer
        yield* writer.write(encodeClientFrame({ _tag: 'Hello', token: 'alice-token', protocol: { min: 3, max: 3 } }))
        yield* pull
        const bad = { _tag: 'Invoke', id: 'r1', operation: 'joined.side', input: { key: 'x' }, correlationId: 7 }
        const good = { _tag: 'Invoke', id: 'r2', operation: 'joined.side', input: { key: 'good' } }
        yield* writer.write(encodeClientFrame({ _tag: 'Joined', id: 'j1', calls: [bad, 'not a call', good] }))
        const tags: Array<string> = []
        while (!(tags.includes('Taken') && tags.includes('Result r2')))
          for (const text of yield* pull) {
            const frame = yield* decodeServerFrame(text)
            tags.push('id' in frame && frame._tag !== 'Taken' ? `${frame._tag} ${frame.id}` : frame._tag)
          }
        assert.sameMembers(tags, ['Failure r1', 'ProtocolError', 'Result r2', 'Taken'])
      }),
    )

    it.effect('the server gives way between the calls of one message: a page asked meanwhile runs before the rest', () =>
      Effect.gen(function* () {
        const t = yield* start()
        const reads = yield* Effect.forEach(keys('held', 100), t.ask)
        yield* ranMore(t.ran, 1)
        assert.strictEqual(yield* t.client.invoke(page, { key: 'p' }), 'page of p')
        assert.isBelow(t.order.indexOf('page p'), 100, 'the page did not wait for the last of the hundred')
        yield* Deferred.succeed(t.release, undefined)
        yield* Fiber.joinAll(reads)
      }),
    )

    it.effect('a change keeps its place behind the feeds asked before it, and a read asked after it stays behind it', () =>
      Effect.gen(function* () {
        const t = yield* start({ lost: 'Taken' })
        yield* t.ask('first')
        yield* ranMore(t.ran, 1)
        const watching = yield* t.client.stream(feed, { key: 'f' }).pipe(Stream.runDrain, Effect.forkChild({ startImmediately: true }))
        yield* Queue.takeN(t.asked, 2)
        const read = yield* t.ask('before')
        const changing = yield* Effect.forkChild(t.client.invoke(change, { key: 'c' }), { startImmediately: true })
        const paged = yield* Effect.forkChild(t.client.invoke(page, { key: 'p' }), { startImmediately: true })
        yield* Fiber.join(changing)
        yield* Fiber.join(paged)
        assert.deepStrictEqual(t.left(), ['side first', 'feed f', 'change c', 'page p'], 'the change waited for nothing but the feed in front of it')
        assert.isBelow(t.order.indexOf('feed f'), t.order.indexOf('change c'), 'the feed hears of the change')
        assert.isBelow(t.order.indexOf('change c'), t.order.indexOf('page p'), 'the page read after it sees it')
        yield* Fiber.interruptAll([watching, read])
      }),
    )

    it.effect('a feed given up before it left is never sent, and one the server has not started is never run', () =>
      Effect.gen(function* () {
        const t = yield* start({ lost: 'Taken' })
        yield* t.ask('first')
        yield* ranMore(t.ran, 1)
        const waiting = yield* t.client.stream(feed, { key: 'gone' }).pipe(Stream.runDrain, Effect.forkChild({ startImmediately: true }))
        yield* Queue.takeN(t.asked, 2)
        yield* Fiber.interrupt(waiting)
        assert.strictEqual(yield* t.client.invoke(change, { key: 'c' }), 'changed c')
        assert.deepStrictEqual(t.left(), ['side first', 'change c'], 'neither the feed nor a Cancel for it')

        const socket = yield* Socket.makeWebSocket(t.server.wsUrl)
        const pull = yield* Socket.readerString(socket)
        const writer = yield* socket.writer
        yield* writer.write(encodeClientFrame({ _tag: 'Hello', token: 'alice-token', protocol: { min: 3, max: 3 } }))
        yield* pull
        const calls = keys('n', 200).map(key => ({ _tag: 'Invoke', id: key, operation: 'joined.side', input: { key } }))
        yield* writer.write(encodeClientFrame({ _tag: 'Joined', id: 'j1', calls }))
        yield* writer.write(encodeClientFrame({ _tag: 'Cancel', id: 'n199' }))
        for (let taken = false; !taken;) taken = (yield* pull).some(text => text.startsWith('{"_tag":"Taken"'))
        assert.include(t.order, 'side n198')
        assert.notInclude(t.order, 'side n199')
      }),
    )

    it.effect('one message carries at most 64 KB of calls, less when the server takes less', () =>
      Effect.gen(function* () {
        const long = (index: number) => `${index}${'x'.repeat(20_000)}`
        const t = yield* start()
        yield* Effect.forEach([0, 1, 2, 3, 4, 5, 6], index => t.client.invoke(side, { key: long(index) }), { concurrency: 'unbounded' })
        for (const { text } of t.sent) assert.isAtMost(text.length, 64 * 1024)
        assert.isAtMost(t.left().length, 4)

        const small = yield* start({ server: { maxFrameBytes: 30_000 } })
        yield* Effect.forEach(keys('k', 200), key => small.client.invoke(side, { key }), { concurrency: 'unbounded' })
        for (const { text } of small.sent) assert.isAtMost(text.length, 10_000)
        assert.strictEqual(yield* small.client.invoke(change, { key: 'y'.repeat(29_000) }), `changed ${'y'.repeat(29_000)}`)
      }),
    )

    it.effect('an old page on this server, and this page on an old server, send every call on its own', () =>
      Effect.gen(function* () {
        for (const setup of [{ client: { protocol: { min: 1, max: 2 } } }, { server: { protocol: { min: 1, max: 2 } } }]) {
          const t = yield* start(setup)
          yield* Effect.forEach(['a', 'b', 'c'], key => t.client.invoke(side, { key }), { concurrency: 'unbounded' })
          assert.strictEqual(yield* t.client.protocol, 2)
          assert.deepStrictEqual(t.left(), ['side a', 'side b', 'side c'])
        }
      }),
    )

    it.effect('a joined read still carries the tag of the answer the device holds', () =>
      Effect.gen(function* () {
        const held = new Map<string, { readonly etag: string; readonly value: Schema.Json }>()
        const store: AnswerStore = {
          get: key => Effect.sync(() => held.get(key)),
          put: (key, answer) => Effect.sync(() => void held.set(key, answer)),
          clear: Effect.sync(() => held.clear()),
        }
        const t = yield* start({ store })
        const both = Effect.forEach(['a', 'b'], key => t.client.invoke(side, { key }), { concurrency: 'unbounded' })
        assert.deepStrictEqual(yield* both, ['side of a', 'side of b'])
        const before = t.sent.length
        assert.deepStrictEqual(yield* both, ['side of a', 'side of b'])
        // The two may leave in one message or in two: what counts is that each names the answer it holds.
        const again = t.sent.slice(before).map(message => message.text)
        assert.isTrue(
          again.every(text => text.startsWith('{"_tag":"Joined"')),
          again.join('\n'),
        )
        const tags = again.join('').split('"ifNoneMatch":"').slice(1)
        assert.strictEqual(tags.length, 2)
        assert.isTrue(
          tags.every(tag => !tag.startsWith('"')),
          'a tag, not an empty one',
        )
      }),
    )
  })
})
