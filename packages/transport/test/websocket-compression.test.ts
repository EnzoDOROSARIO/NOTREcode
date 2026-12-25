import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Host, type HostShape } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { layerStaticTokens, serve } from '../src/index.ts'
import { decodeServerFrame, encodeClientFrame } from '../src/protocol.ts'

/** About 40 KB, with characters of two, three and four bytes. */
const lines = Array.from({ length: 1000 }, (_, index) => `ligne ${index}: déjà vu, 日本語, 🎄`)
const history = defineOperation({ id: 'history.list', kind: 'query', input: Schema.Struct({}), output: Schema.Array(Schema.String) })
const feed = defineOperation({ id: 'history.watch', kind: 'stream', input: Schema.Struct({}), output: Schema.Array(Schema.String) })
const historyPlugin = definePlugin({
  id: 'history',
  version: '1.0.0',
  operations: [history, feed],
  setup: Effect.succeed([
    contribute(history).impl({ name: 'impl', run: () => Effect.succeed(lines) }),
    contribute(feed).impl({ name: 'impl', run: () => Stream.make(lines) }),
  ]),
})

/** Every frame but the welcome that a client with these headers receives for one read and one stream, as text. */
const framesFor = (headers: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([historyPlugin])
    const tokens = new Map([['alice-token', { participant: { id: 'alice', kind: 'human' as const }, scope: { project: 'p1' } }]])
    const server = yield* serve({ expose: ['history.list', 'history.watch'] }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(tokens)),
    )
    const dial = yield* Socket.WebSocketConstructor
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => dial(server.wsUrl, { headers })),
      opened => Effect.sync(() => opened.close()),
    )
    const frames = yield* Effect.callback<ReadonlyArray<string>>(resume => {
      const received: Array<string> = []
      socket.addEventListener('error', () => resume(Effect.die(new Error('WebSocket failed to open'))))
      socket.addEventListener('open', () => socket.send(encodeClientFrame({ _tag: 'Hello', token: 'alice-token', protocol: { min: 1, max: 2 } })))
      socket.addEventListener('message', event => {
        const text = String(event.data)
        if (text.startsWith('{"_tag":"Welcome"')) {
          // An etag nobody holds: the answer comes whole and names its own, which is what a page keeps it under.
          socket.send(JSON.stringify({ _tag: 'Invoke', id: 'read', operation: 'history.list', input: {}, ifNoneMatch: 'none' }))
          return
        }
        received.push(text)
        if (text.includes('"id":"read"')) socket.send(encodeClientFrame({ _tag: 'Stream', id: 'feed', operation: 'history.watch', input: {} }))
        if (text.startsWith('{"_tag":"Complete"')) resume(Effect.succeed(received))
      })
    })

    return { frames, extensions: 'extensions' in socket ? String(socket.extensions) : 'unknown' }
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor))

/** This machine has one network address beside its loopback, and a name. */
const onDesk = Effect.updateService(Host, (host): HostShape => ({
  ...host,
  networkAddresses: Effect.succeed([{ address: '198.51.100.4', family: 'IPv4', internal: false }]),
  hostname: Effect.succeed('Desk.local'),
}))

/** The server's answer to an upgrade that offers `permessage-deflate`, as every browser does, sent with these headers. */
const upgradeAnswer = (headers: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([])
    const server = yield* serve({ expose: [] }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(new Map())))
    const { host, port } = new URL(server.url)
    const socket = yield* NodeSocket.makeNet({ host: '127.0.0.1', port: Number(port) })
    const pull = yield* Socket.readerString(socket)
    const writer = yield* socket.writer
    const sent = {
      Host: host,
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Extensions': 'permessage-deflate; client_max_window_bits',
      ...headers,
    }
    const lines = Object.entries(sent).map(([name, value]) => `${name}: ${value}`)
    yield* writer.write(['GET / HTTP/1.1', ...lines, '', ''].join('\r\n'))
    const answer = yield* pull

    return answer.join('')
  }).pipe(Effect.scoped, onDesk)

/**
 * A page on the server's own machine gets plain text frames: a compressed frame waits for a worker thread and the event
 * loop, one frame after another, and saves nothing on a loopback. A page behind a proxy or a tunnel keeps the compression.
 */
describe('Node WebSocket compression', () => {
  it.live.each([
    ['localhost', { Host: 'localhost:7340' }],
    ['a loopback address', {}],
    ["the machine's name", { Host: 'desk.local:7340' }],
    ["the machine's short name", { Host: 'desk' }],
    ["the machine's network address", { Host: '198.51.100.4:7340' }],
    ['a proxied name, from this machine', { Host: 'desk.example.net', 'X-Forwarded-For': '198.51.100.4', 'X-Forwarded-Host': 'desk.example.net' }],
  ] as const)('sends plain text to a page on the same machine that opened %s', ([, headers]) =>
    Effect.map(upgradeAnswer(headers), answer => {
      assert.match(answer, /^HTTP\/1\.1 101 /u)
      assert.notMatch(answer, /permessage-deflate/u)
    }),
  )

  it.live.each([
    ['a proxy that forwards another address', { 'X-Forwarded-For': '203.0.113.7' }],
    ['two proxies, the near one on this machine', { 'X-Forwarded-For': '203.0.113.7, 127.0.0.1' }],
    ['a proxy that says so in the standard header', { Forwarded: 'for=203.0.113.7' }],
    ['a proxy that forwards the name alone', { 'X-Forwarded-Host': 'notre.example.com' }],
    ['a public tunnel', { 'Tailscale-Funnel-Request': '?1', 'X-Forwarded-For': '198.51.100.4' }],
    ['a tunnel that keeps the public name', { Host: 'notre.example.com' }],
  ] as const)('compresses for a page behind %s', ([, headers]) => Effect.map(upgradeAnswer(headers), answer => assert.match(answer, /permessage-deflate/u)))

  it.live('changes nothing in the handshake but the extension', () =>
    Effect.gen(function* () {
      const plain = yield* upgradeAnswer({})
      const compressed = yield* upgradeAnswer({ 'X-Forwarded-For': '203.0.113.7' })
      const others = (answer: string) => answer.split('\r\n').filter(line => !line.toLowerCase().startsWith('sec-websocket-extensions:'))
      assert.deepStrictEqual(others(plain), others(compressed))
    }),
  )

  it.live('sends the same answer, etag and stream element either way', () =>
    Effect.gen(function* () {
      const plain = yield* framesFor({})
      const compressed = yield* framesFor({ 'x-forwarded-for': '203.0.113.7' })
      assert.strictEqual(plain.extensions, '')
      assert.match(compressed.extensions, /permessage-deflate/u)
      assert.deepStrictEqual(plain.frames, compressed.frames)
      const answer = yield* decodeServerFrame(plain.frames[0] ?? '')
      assert.deepInclude(answer, { _tag: 'Result', output: lines })
      assert.include(plain.frames[0], '"etag":')
    }),
  )
})
