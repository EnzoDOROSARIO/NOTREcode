import { contribute } from '@notrecode/kernel/contribution'
import { CallerSession, CurrentInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, PubSub, Queue, Ref, Schema, Stream } from 'effect'

export class NotFound extends Schema.TaggedError<NotFound>()('NotFound', { id: Schema.String }) {}

export const whoami = defineOperation({
  id: 'test.whoami',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ participant: Schema.String, kind: Schema.String, project: Schema.String, correlationId: Schema.String }),
})

export const itemsGet = defineOperation({
  id: 'items.get',
  kind: 'query',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String, at: Schema.Date }),
  error: NotFound,
})

/** What the live session says about a call: whether it exists, whether it is a browser connection, and where it is from. */
export const sessionFacts = defineOperation({
  id: 'test.session',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ known: Schema.Boolean, connection: Schema.Boolean, local: Schema.Boolean }),
})

/** The same facts from a write: the transport gives each write a session of its own. */
export const sessionFactsWrite = defineOperation({
  id: 'test.session.write',
  kind: 'mutation',
  input: Schema.Struct({}),
  output: sessionFacts.output,
})

export const secretRead = defineOperation({ id: 'secret.read', kind: 'query', input: Schema.Struct({}), output: Schema.String })

export const hang = defineOperation({ id: 'test.hang', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })

export const ticks = defineOperation({ id: 'test.ticks', kind: 'stream', input: Schema.Struct({}), output: Schema.Number })

const LogItem = Schema.Struct({ cursor: Schema.String, text: Schema.String })

export const logAppend = defineOperation({ id: 'log.append', kind: 'mutation', input: Schema.Struct({ text: Schema.String }), output: LogItem })

/** Supports resume: takes an optional `cursor` and emits items carrying theirs, strictly after the given one. */
export const logWatch = defineOperation({
  id: 'log.watch',
  kind: 'subscription',
  input: Schema.Struct({ cursor: Schema.optionalKey(Schema.String) }),
  output: LogItem,
})

/** Mirrors plugins/threads `messages.watch`: a numeric `seq` cursor, and a kernel resume contract that stringifies it. */
const SeqItem = Schema.Struct({ seq: Schema.Number, text: Schema.String })

const SeqInput = Schema.Struct({ cursor: Schema.optionalKey(Schema.Number) })

export const seqAppend = defineOperation({ id: 'test.seq.append', kind: 'mutation', input: Schema.Struct({ text: Schema.String }), output: SeqItem })

export const seqWatch = defineOperation({
  id: 'test.seq.watch',
  kind: 'subscription',
  input: SeqInput,
  output: SeqItem,
  onGenerationChange: 'restart',
  resume: {
    cursor: output => String(output.seq),
    from: (input, cursor) => ({ ...input, cursor: Number(cursor) }),
  },
})

/** As fast as the server pulls: an endless numbered feed that resumes after a `seq` cursor (a fast producer). */
export const flood = defineOperation({
  id: 'test.flood',
  kind: 'subscription',
  input: SeqInput,
  output: SeqItem,
  resume: {
    cursor: output => String(output.seq),
    from: (input, cursor) => ({ ...input, cursor: Number(cursor) }),
  },
})

/** A finite fast stream with no cursor at all: it cannot resume, so a slow consumer must backpressure it. */
export const burst = defineOperation({ id: 'test.burst', kind: 'stream', input: Schema.Struct({ count: Schema.Int }), output: Schema.Number })

/**
 * A live feed two subscribers may watch at once: its contract says the transport may run it once and fan it out, which
 * a test proves by counting runs. Every run announces itself, so a test waits on that instead of sleeping.
 */
export const sharedFeed = defineOperation({ id: 'test.shared.feed', kind: 'subscription', input: Schema.Struct({}), output: Schema.Number, fanout: true })

/** The same live feed without the fanout contract: each subscriber gets a run of its own. */
export const ownFeed = defineOperation({ id: 'test.own.feed', kind: 'subscription', input: Schema.Struct({}), output: Schema.Number })

interface Feed {
  readonly bus: PubSub.PubSub<number>
  readonly runs: Ref.Ref<number>
  /** Resolved by the first run of the source: a subscriber is attached by then. */
  readonly started: Deferred.Deferred<void>
}

/** One run of a feed: counted, announced, then the live elements of the bus it subscribed to. */
const liveFeed = (feed: Feed) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(feed.bus)
      yield* Ref.update(feed.runs, runs => runs + 1)
      yield* Deferred.succeed(feed.started, undefined)

      return Stream.fromSubscription(subscription)
    }),
  )

/** Signals the transport tests wait on instead of sleeping. */
const callerFacts = Effect.map(CallerSession, session => ({
  known: session !== undefined,
  connection: session?.connection !== undefined,
  local: session?.local === true,
}))

export const makeFixtures = Effect.gen(function* () {
  const hangStarted = yield* Deferred.make<void>()
  const invokeCancelled = yield* Deferred.make<void>()
  const streamCancelled = yield* Deferred.make<void>()
  const secretReads = yield* Ref.make(0)
  const log = yield* PubSub.unbounded<typeof LogItem.Type>()
  const items: Array<typeof LogItem.Type> = []
  const seqLog = yield* PubSub.unbounded<typeof SeqItem.Type>()
  const seqItems: Array<typeof SeqItem.Type> = []
  /** Elements the flood and burst sources produced: what the server pulled, whatever reached the client. */
  const pulled = yield* Ref.make(0)
  /** One entry each time a flood source ends (a lag or a cancel interrupts it). */
  // audit-justified unbounded-queue: test signal, one entry per ended subscription
  const floodEnded = yield* Queue.unbounded<void>()
  const feed = Effect.gen(function* () {
    return {
      bus: yield* PubSub.unbounded<number>(),
      runs: yield* Ref.make(0),
      started: yield* Deferred.make<void>(),
    }
  })
  const shared = yield* feed
  const own = yield* feed

  const watch = (cursor: string | undefined) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before slicing the log: append and publish happen in one synchronous step, so nothing falls between.
        const live = yield* PubSub.subscribe(log)

        const after = Number(cursor ?? '0')
        const backlog = items.filter(item => Number(item.cursor) > after)
        const last = Number(backlog.at(-1)?.cursor ?? after)
        return Stream.fromIterable(backlog).pipe(Stream.concat(Stream.fromSubscription(live).pipe(Stream.filter(item => Number(item.cursor) > last))))
      }),
    )

  const watchSeq = (after: number | undefined) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const live = yield* PubSub.subscribe(seqLog)

        const cursor = after ?? 0
        const backlog = seqItems.filter(item => item.seq > cursor)
        const last = backlog.at(-1)?.seq ?? cursor
        return Stream.fromIterable(backlog).pipe(Stream.concat(Stream.fromSubscription(live).pipe(Stream.filter(item => item.seq > last))))
      }),
    )

  const plugin = definePlugin({
    id: 'transport-fixtures',
    version: '1.0.0',
    operations: [
      whoami,
      sessionFacts,
      sessionFactsWrite,
      itemsGet,
      secretRead,
      hang,
      ticks,
      logAppend,
      logWatch,
      seqAppend,
      seqWatch,
      flood,
      burst,
      sharedFeed,
      ownFeed,
    ],
    setup: Effect.succeed([
      contribute(sessionFacts).impl({ name: 'impl', run: () => callerFacts }),
      contribute(sessionFactsWrite).impl({ name: 'impl', run: () => callerFacts }),
      contribute(whoami).impl({
        name: 'impl',
        run: () =>
          Effect.map(Effect.service(CurrentInvocation), invocation => ({
            participant: invocation.participant.id,
            kind: invocation.participant.kind,
            project: invocation.scope.project ?? 'none',
            correlationId: invocation.correlationId,
          })),
      }),
      contribute(itemsGet).impl({
        name: 'impl',
        run: input =>
          input.id === 'i1' ? Effect.succeed({ id: 'i1', at: new Date('2026-11-23T00:00:00.000Z') }) : Effect.fail(new NotFound({ id: input.id })),
      }),
      contribute(secretRead).impl({
        name: 'impl',
        run: () =>
          Effect.as(
            Ref.update(secretReads, count => count + 1),
            'secret',
          ),
      }),
      contribute(hang).impl({
        name: 'impl',
        run: () =>
          Deferred.succeed(hangStarted, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(invokeCancelled, undefined)),
          ),
      }),
      contribute(ticks).impl({
        name: 'impl',
        run: () => Stream.concat(Stream.make(1), Stream.never).pipe(Stream.ensuring(Deferred.succeed(streamCancelled, undefined))),
      }),
      contribute(logAppend).impl({
        name: 'impl',
        run: input =>
          Effect.sync(() => {
            const item = { cursor: String(items.length + 1), text: input.text }
            items.push(item)
            PubSub.publishUnsafe(log, item)
            return item
          }),
      }),
      contribute(logWatch).impl({ name: 'impl', run: input => watch(input.cursor) }),
      contribute(seqAppend).impl({
        name: 'impl',
        run: input =>
          Effect.sync(() => {
            const item = { seq: seqItems.length + 1, text: input.text }
            seqItems.push(item)
            PubSub.publishUnsafe(seqLog, item)
            return item
          }),
      }),
      contribute(seqWatch).impl({ name: 'impl', run: input => watchSeq(input.cursor) }),
      contribute(flood).impl({
        name: 'impl',
        run: input =>
          Stream.iterate((input.cursor ?? 0) + 1, seq => seq + 1).pipe(
            Stream.map(seq => ({ seq, text: `f${seq}` })),
            Stream.tap(() => Ref.update(pulled, count => count + 1)),
            Stream.ensuring(Queue.offer(floodEnded, undefined)),
          ),
      }),
      contribute(burst).impl({
        name: 'impl',
        run: input =>
          Stream.range(1, input.count).pipe(
            Stream.rechunk(1),
            Stream.tap(() => Ref.update(pulled, count => count + 1)),
          ),
      }),
      contribute(sharedFeed).impl({ name: 'impl', run: () => liveFeed(shared) }),
      contribute(ownFeed).impl({ name: 'impl', run: () => liveFeed(own) }),
    ]),
  })
  return { plugin, hangStarted, invokeCancelled, streamCancelled, secretReads, pulled, floodEnded, shared, own }
})

export const extraPlugin = definePlugin({ id: 'extra', version: '1.0.0', setup: Effect.succeed([]) })
