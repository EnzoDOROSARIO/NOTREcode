/**
 * The same long thread, opened, reloaded, reconnected and edited offline through our transport, Syncular and TanStack DB.
 *
 *   node poc/sync-engines/bench.ts [messages=2000] [rounds=5]
 *
 * One JSON line per engine and case. Bytes are counted in both directions, as sent and deflated frame by frame. Times are
 * medians on one machine without a network: Syncular's transport is a function call here and ours a loopback socket, so a
 * time compares an engine with itself, not with the other. Nothing here is a browser: OPFS, workers and tabs are not run.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type Message, messagesSend, messagesWatch } from '@notrecode/threads/contracts'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { connect } from '@notrecode/transport/client'
import { SyncClient } from '@syncular/client'
import { openSqliteDatabase } from '@syncular/client/sqlite'
import { ensureSyncServerReady, handleSyncRequest, MemorySegmentStore, seedMutations, type SyncServerConfig } from '@syncular/server'
import { SqliteServerStorage } from '@syncular/server/sqlite'
import { createCollection } from '@tanstack/db'
import { Console, Effect, FileSystem, Layer, Path, PubSub, Stdio, Stream } from 'effect'
import { Socket } from 'effect/socket'

const [messagesArg, roundsArg] = await Effect.runPromise(Effect.flatMap(Stdio.Stdio, stdio => stdio.args).pipe(Effect.provide(NodeServices.layer)))
const messageCount = Number(messagesArg ?? '2000')
const rounds = Number(roundsArg ?? '5')
const thread = 'thread-bench'
/** What a view opens on: the newest page. Syncular gets the same page through its scope. */
const pageSize = 100
/** Messages that arrive while a client is away. */
const missed = 3

const message = (seq: number): Message => ({
  id: `message-${seq}`,
  thread,
  seq,
  parts: [
    { _tag: 'Text', text: `Reading module ${seq}. `.repeat(4) },
    { _tag: 'ToolCall', callId: `call-${seq}`, tool: 'fs.read', input: { path: `/src/module-${seq}.ts` } },
    { _tag: 'ToolResult', callId: `call-${seq}`, output: `${'export const value = 1\n'.repeat(160)}// ${seq}\n`, isError: false },
  ],
  author: { id: 'agent:bench', kind: 'agent', installation: null },
  onBehalfOf: null,
  correlationId: `correlation-${seq}`,
  at: 1_790_000_000_000 + seq,
})

const deflated = (bytes: Uint8Array<ArrayBuffer>) =>
  Effect.promise(async () => (await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()).byteLength)

/** Every frame a case put on the wire, both ways. */
const wire = () => {
  const frames: Array<Uint8Array<ArrayBuffer>> = []
  return {
    add: (frame: Uint8Array | string) => void frames.push(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)),
    take: Effect.gen(function* () {
      const taken = frames.splice(0)
      const sizes = yield* Effect.forEach(taken, deflated)

      return { frames: taken.length, bytes: taken.reduce((sum, frame) => sum + frame.byteLength, 0), deflated: sizes.reduce((sum, size) => sum + size, 0) }
    }),
  }
}
type Wire = ReturnType<typeof wire>

const median = (values: ReadonlyArray<number>) =>
  Math.round((values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? Number.NaN) * 10) / 10

/** Runs a case `rounds` times and prints the last round's bytes with the median time. */
const measure = <E, R>(options: { readonly engine: string; readonly name: string; readonly wire: Wire; readonly run: Effect.Effect<unknown, E, R> }) =>
  Effect.gen(function* () {
    const times: Array<number> = []
    let bytes = yield* options.wire.take
    let result: unknown
    for (let round = 0; round < rounds; round++) {
      const started = performance.now()
      result = yield* options.run
      times.push(performance.now() - started)
      bytes = yield* options.wire.take
    }
    yield* Console.log(JSON.stringify({ engine: options.engine, case: options.name, ...bytes, ms: median(times), result }))
  })

const ours = Effect.gen(function* () {
  const stored = Array.from({ length: messageCount }, (_, index) => message(index + 1))
  const posted = yield* PubSub.unbounded<Message>()
  const plugin = definePlugin({
    id: 'bench-threads',
    version: '1.0.0',
    operations: [messagesWatch, messagesSend],
    setup: Effect.succeed([
      contribute(messagesWatch).impl({
        name: 'impl',
        run: input => {
          const after = stored.filter(each => each.seq > (input.cursor ?? 0))
          const page = input.tail === undefined ? after : after.slice(-input.tail)
          return Stream.concat(
            Stream.succeed({ _tag: 'Snapshot' as const, thread, messages: page, cursor: stored.length }),
            Stream.map(Stream.fromPubSub(posted), each => ({ _tag: 'Delta' as const, message: each, cursor: each.seq })),
          )
        },
      }),
      contribute(messagesSend).impl({
        name: 'impl',
        run: () => {
          const next = message(stored.length + 1)
          stored.push(next)
          return Effect.as(PubSub.publish(posted, next), next)
        },
      }),
    ]),
  })
  const kernel = yield* makeKernel([plugin])
  const tokens = new Map([['bench-token', { participant: { id: 'bench', kind: 'human' as const }, scope: { project: 'bench' } }]])
  const server = yield* serve({ expose: [messagesWatch.id, messagesSend.id], port: 0 }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(tokens)),
  )
  const counted = wire()
  const sockets = Layer.effect(Socket.WebSocketConstructor)(
    Effect.map(Effect.service(Socket.WebSocketConstructor), make => (url: string) => {
      const socket = make(url)
      socket.addEventListener('message', event => {
        if (typeof event.data === 'string') counted.add(event.data)
      })
      const send = socket.send.bind(socket)
      socket.send = frame => {
        if (typeof frame === 'string') counted.add(frame)
        send(frame)
      }
      return socket
    }),
  ).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor))
  /** A tab that connects, reads the page after `cursor` and leaves. */
  const visit = (input: { readonly cursor?: number; readonly tail?: number }) =>
    Effect.gen(function* () {
      const client = yield* connect(server.wsUrl, { token: 'bench-token' })
      const page = yield* client.stream(messagesWatch, { thread, ...input }).pipe(Stream.take(1), Stream.runCollect)

      return page.flatMap(event => (event._tag === 'Snapshot' ? event.messages : [event.message])).length
    }).pipe(Effect.scoped, Effect.provide(sockets))

  yield* measure({ engine: 'ours', name: 'open the newest page', wire: counted, run: visit({ tail: pageSize }) })
  yield* measure({ engine: 'ours', name: 'reload with a stored page, nothing new', wire: counted, run: Effect.suspend(() => visit({ cursor: stored.length })) })
  yield* measure({ engine: 'ours', name: 'reload with no stored page', wire: counted, run: visit({ tail: pageSize }) })
  yield* measure({
    engine: 'ours',
    name: `reconnect after ${missed} messages`,
    wire: counted,
    run: Effect.suspend(() => {
      const cursor = stored.length
      for (let index = 0; index < missed; index++) stored.push(message(stored.length + 1))
      return visit({ cursor })
    }),
  })
  yield* measure({ engine: 'ours', name: 'second tab, the first one open', wire: counted, run: Effect.suspend(() => visit({ cursor: stored.length })) })
  yield* Console.log(JSON.stringify({ engine: 'ours', case: 'offline edit', result: 'refused by decision: the text stays a draft' }))
})

const table = {
  name: 'messages',
  columns: [
    { name: 'id', type: 'string' as const, nullable: false },
    { name: 'page', type: 'string' as const, nullable: false },
    { name: 'seq', type: 'integer' as const, nullable: false },
    { name: 'body', type: 'string' as const, nullable: false },
  ],
  primaryKey: 'id',
  scopes: ['page:{page}'],
}
const schema = { version: 1, tables: [table] }
const newestPage = `${thread}/newest`
const row = (seq: number) => ({
  table: 'messages',
  op: 'upsert' as const,
  values: { id: `message-${seq}`, page: seq > messageCount - pageSize ? newestPage : `${thread}/older`, seq, body: JSON.stringify(message(seq)) },
})

const syncular = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-poc-sync-' })
  const config: SyncServerConfig = {
    schema,
    storage: new SqliteServerStorage(path.join(folder, 'server.db')),
    segments: new MemorySegmentStore(),
    // The server decides: this actor holds the pages of one thread, whatever the client asks for.
    resolveScopes: ({ actorId }) => (actorId === 'bench' ? { page: [newestPage, `${thread}/older`] } : {}),
    // Rows travel in the answer itself, so one counter sees every byte.
    limits: { inlineSegmentMaxBytes: 64 * 1024 * 1024 },
  }
  yield* Effect.promise(() => ensureSyncServerReady(config))
  let batch = 0
  let last = 0
  const post = (count: number) =>
    Effect.promise(() => {
      const mutations = Array.from({ length: count }, (_, index) => row(last + index + 1))
      last += count
      batch += 1
      return seedMutations(config, { partition: 'bench', actorId: 'bench', commitId: `seed-${batch}` }, mutations)
    })
  for (let sent = 0; sent < messageCount; sent += pageSize) yield* post(Math.min(pageSize, messageCount - sent))

  const counted = wire()
  let online = true
  let counting = true
  const visit = (file: string, edit?: () => { readonly id: string }) =>
    Effect.acquireUseRelease(
      Effect.promise(async () => {
        const database = openSqliteDatabase(path.join(folder, file))
        const client = new SyncClient({
          database,
          schema,
          transport: async request => {
            if (!online) throw new Error('offline')
            if (counting) counted.add(request)
            const answer = await handleSyncRequest(request, { ...config, partition: 'bench', actorId: 'bench' })
            if (counting) counted.add(answer)
            return answer
          },
        })
        await client.start()
        return client
      }),
      client =>
        Effect.promise(async () => {
          if (client.units().length === 0) client.subscribe({ page: newestPage })
          if (edit !== undefined) client.mutate([{ table: 'messages', op: 'patch', values: { ...edit(), body: 'edited offline' } }])
          if (online) await client.syncUntilIdle()
          return client.query('SELECT count(*) AS rows FROM messages')[0]?.['rows']
        }),
      client => Effect.promise(() => client.close()),
    )

  let opened = 0
  yield* measure({ engine: 'syncular', name: 'open the newest page', wire: counted, run: Effect.suspend(() => visit(`open-${opened++}.db`)) })
  yield* visit('kept.db')
  yield* measure({ engine: 'syncular', name: 'reload with a stored page, nothing new', wire: counted, run: visit('kept.db') })
  yield* measure({ engine: 'syncular', name: `reconnect after ${missed} messages`, wire: counted, run: post(missed).pipe(Effect.andThen(visit('kept.db'))) })
  yield* Console.log(JSON.stringify({ engine: 'syncular', case: 'second tab, the first one open', result: 'not run: a follower tab needs a browser' }))
  let edited = messageCount
  yield* measure({
    engine: 'syncular',
    name: 'offline edit, restart, send',
    wire: counted,
    run: Effect.gen(function* () {
      const id = `message-${edited--}`
      online = false
      yield* visit('kept.db', () => ({ id }))
      online = true
      yield* visit('kept.db')
      // A device that never saw the edit reads it from the server; its first page is not part of the case.
      counting = false
      const other = `other-${id}.db`
      yield* visit(other)
      counting = true
      const seen = openSqliteDatabase(path.join(folder, other))
      const body = seen.query('SELECT body FROM messages WHERE id = ?', [id])[0]?.['body']
      seen.close()
      if (body !== 'edited offline') return yield* Effect.die(new Error('the offline edit never reached the server'))

      return 'reached another device'
    }),
  })
})

/** TanStack DB replaces the store behind our stream, so its bytes are ours; what it adds is this work in the page. */
const tanstack = Effect.gen(function* () {
  const page = Array.from({ length: pageSize }, (_, index) => message(messageCount - pageSize + index + 1))
  const fill = Effect.promise(async () => {
    const collection = createCollection<Message, string>({
      getKey: each => each.id,
      sync: {
        sync: ({ begin, write, commit, markReady }) => {
          begin()
          for (const each of page) write({ type: 'insert', value: each })
          commit()
          markReady()
        },
      },
    })
    await collection.preload()
    return collection
  })
  yield* measure({ engine: 'tanstack-db', name: 'put the newest page in the store', wire: wire(), run: Effect.map(fill, collection => collection.size) })
})

await Effect.runPromise(
  Effect.all([ours, syncular, tanstack], { discard: true }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.provide(NodeSocket.layerWebSocketConstructor),
  ),
)
