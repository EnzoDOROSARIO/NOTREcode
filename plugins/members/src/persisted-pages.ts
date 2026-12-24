import { Codecs } from '@notrecode/kernel/codecs'
import type { Participant } from '@notrecode/kernel/invocation'
import { Policy } from './policy.ts'
import { type InvalidateWhere, Invalidation, type RequestOptions, type TransportClient } from '@notrecode/transport/client'
import { Clock, Duration, Effect, Option, Predicate, Schema, type Scope, Stream } from 'effect'
import { MembersFailure } from './contracts.ts'
import type { PageRead, PageSource } from './page-use.ts'

/** One answer on the device: `bytes` is its JSON length, `at` when it was written. */
export interface DeviceRow {
  readonly key: string
  readonly value: Schema.Json
  readonly at: number
  readonly bytes: number
}

/** The device store under the pages, IndexedDB in a browser (`indexedDbRows`). */
export interface DeviceRows {
  readonly get: (key: string) => Effect.Effect<Option.Option<DeviceRow>>
  readonly write: (options: { readonly put: ReadonlyArray<DeviceRow>; readonly remove: ReadonlyArray<string> }) => Effect.Effect<void>
  /** Every row's key, age and size, for the caps. */
  readonly sizes: Effect.Effect<ReadonlyArray<Omit<DeviceRow, 'value'>>>
  readonly clear: Effect.Effect<void>
}

/** What `threads.access` says of one thread, as far as keeping its pages goes. */
export interface PageAccess {
  readonly visibility: 'shared' | 'private'
  readonly createdBy: string | null
  readonly enforced: boolean
}

/** The server's word on a thread, or that it gave none: a restart or a dropped connection says nothing about access. */
export type AccessAnswer = PageAccess | 'refused' | 'unanswered'

const refuses = (error: unknown) =>
  Predicate.isTagged(error, 'OperationDenied') ||
  Predicate.isTagged(error, 'Unauthenticated') ||
  (error instanceof MembersFailure && (error.reason === 'forbidden' || error.reason === 'not-found'))

/** `threads.access`, asked for the pages: only a refusal or a missing thread is `refused`, any other failure `unanswered`. */
export const accessAnswer = <E>(asked: Effect.Effect<PageAccess, E>): Effect.Effect<AccessAnswer> =>
  Effect.catch(asked, error => Effect.succeed<AccessAnswer>(refuses(error) ? 'refused' : 'unanswered'))

// t3code's bounds for a client cache: enough for the threads a person reopens, never the whole history.
const caps = { rows: 256, bytes: 32 * 1024 * 1024, rowBytes: 4 * 1024 * 1024, age: Duration.days(30) }
const firstWriteAfter = Duration.millis(500)
const writeEvery = Duration.seconds(10)
// Keeping a page the server just answered asks at most once a minute; drawing one always asks (`fresh`).
const verdictFor = Duration.minutes(1)
// A browser under load can leave a read of its store unanswered: the page then comes from the server.
const readFor = Duration.seconds(1)
// The access question has no limit of its own: on a connection gone silent the page would wait for it without end.
const accessWithin = Duration.seconds(2)
const pages = 'messages.list'
const liveThread = 'messages.watch'
const decodeThread = Schema.decodeUnknownOption(Schema.Struct({ thread: Schema.String }))

const OlderPage = Schema.Struct({ thread: Schema.String, order: Schema.Literal('desc'), cursor: Schema.Number })
/** One read of an older page, with the key its answer is kept under on the device. */
type OlderPage = typeof OlderPage.Type & { readonly key: string }

/**
 * Only a thread's page below a cursor is kept: a new message lands above it, so nothing but deleting the thread changes
 * it. Only a thread the participant started and shares, or any thread while no organization exists: a private thread and
 * one shared with them never reach the device.
 */
export const keepsPage = (options: { readonly participant: string; readonly access: PageAccess }) =>
  !options.access.enforced || (options.access.visibility === 'shared' && options.access.createdBy === options.participant)

/**
 * A thread's older pages on the device: the first write lands 500 ms after an answer, the next ones at most every 10 s;
 * past 256 rows or 32 MiB the oldest go, and a row older than 30 days is never drawn.
 */
export const pageStore = Effect.fn('page store')(function* (options: {
  readonly rows: DeviceRows
  readonly access: (thread: string) => Effect.Effect<AccessAnswer>
  /** How long the access question may take before it counts as unanswered; two seconds unless a test shortens it. */
  readonly accessWithin?: Duration.Input
}) {
  const scope: Scope.Scope = yield* Effect.scope
  const pending = new Map<string, DeviceRow>()
  const verdicts = new Map<string, { readonly keeps: boolean; readonly at: number }>()
  let lastWrite: number | undefined
  let scheduled = false

  const evict = Effect.gen(function* () {
    const sizes = [...(yield* options.rows.sizes)].sort((left, right) => left.at - right.at)
    let total = sizes.reduce((sum, row) => sum + row.bytes, 0)
    const remove: Array<string> = []
    for (const row of sizes) {
      if (sizes.length - remove.length <= caps.rows && total <= caps.bytes) break
      remove.push(row.key)
      total -= row.bytes
    }
    if (remove.length > 0) yield* options.rows.write({ put: [], remove })
  })
  const flush = Effect.gen(function* () {
    scheduled = false
    lastWrite = yield* Clock.currentTimeMillis
    const put = Array.from(pending.values())
    if (put.length === 0) return
    pending.clear()
    yield* options.rows.write({ put, remove: [] })
    yield* evict
  })
  const schedule = Effect.gen(function* () {
    if (scheduled) return
    scheduled = true
    const now = yield* Clock.currentTimeMillis
    const wait = lastWrite === undefined ? firstWriteAfter : Duration.max(firstWriteAfter, Duration.millis(Duration.toMillis(writeEvery) - (now - lastWrite)))
    yield* Effect.forkIn(Effect.andThen(Effect.sleep(wait), flush), scope)
  })

  return {
    /**
     * Whether `participant` keeps the thread's pages: the last minute's answer, or with `fresh` the server's own now. No
     * answer is neither, and is asked again the next time.
     */
    admits: (read: { readonly participant: Participant; readonly thread: string; readonly fresh?: boolean }) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const participant = Policy.subjectOf(read.participant).id
        const verdictKey = `${participant}\u0000${read.thread}`
        const known = verdicts.get(verdictKey)
        if (read.fresh !== true && known !== undefined && now - known.at < Duration.toMillis(verdictFor)) return known.keeps ? 'keeps' : 'drops'
        const answer = yield* Effect.timeoutOption(options.access(read.thread), options.accessWithin ?? accessWithin)
        const access = Option.getOrElse(answer, () => 'unanswered' as const)
        if (access === 'unanswered') return 'unanswered'
        const keeps = access !== 'refused' && keepsPage({ participant, access })
        verdicts.set(verdictKey, { keeps, at: now })

        return keeps ? 'keeps' : 'drops'
      }),
    get: (key: string) =>
      Effect.gen(function* () {
        const kept = pending.get(key)
        const found = kept === undefined ? Option.flatten(yield* Effect.timeoutOption(options.rows.get(key), readFor)) : Option.some(kept)
        const now = yield* Clock.currentTimeMillis

        return Option.flatMap(found, row => (now - row.at < Duration.toMillis(caps.age) ? Option.some(row.value) : Option.none()))
      }),
    put: (key: string, value: Schema.Json) =>
      Effect.gen(function* () {
        const bytes = JSON.stringify(value).length
        if (bytes > caps.rowBytes) return
        pending.set(key, { key, value, at: yield* Clock.currentTimeMillis, bytes })
        yield* schedule
      }),
    remove: (keys: ReadonlyArray<string>) =>
      Effect.suspend(() => {
        for (const key of keys) pending.delete(key)
        return keys.length === 0 ? Effect.void : options.rows.write({ put: [], remove: keys })
      }),
    /** Every row whose key starts with `prefix`, whichever tab wrote it, and the thread's verdict with them. */
    removeThread: (options_: { readonly prefix: string; readonly participant: Participant; readonly thread: string }) =>
      Effect.gen(function* () {
        verdicts.delete(`${Policy.subjectOf(options_.participant).id}\u0000${options_.thread}`)
        for (const key of pending.keys()) if (key.startsWith(options_.prefix)) pending.delete(key)
        const keys = (yield* options.rows.sizes).flatMap(row => (row.key.startsWith(options_.prefix) ? [row.key] : []))
        if (keys.length > 0) yield* options.rows.write({ put: [], remove: keys })
      }),
    clear: Effect.suspend(() => {
      pending.clear()
      verdicts.clear()
      return options.rows.clear
    }),
    // A reload lands inside the 10 s between writes: the page writes what is pending as it hides or unloads.
    writeNow: flush,
  }
})

type PageStore = Effect.Success<ReturnType<typeof pageStore>>

/**
 * `client` with each kept read of a thread's older page drawn from `store` when it holds it, and kept there after: a
 * reloaded tab draws a page it already read without asking a busy server for it, once the server says the thread is still
 * the participant's to keep. A thread it no longer grants leaves the device and the tab; a refused token empties the store.
 */
export const persistingPages = Effect.fn('persisting pages')(function* (options: {
  readonly client: TransportClient
  readonly store: PageStore
  /** Told of each older page the tab got, for the use count. */
  readonly record?: (read: PageRead) => void
}) {
  const scope: Scope.Scope = yield* Effect.scope
  const client = options.client
  const store = options.store
  // The pages this tab drew or kept, by device key: what a write or a view's `invalidate` can make stale.
  const held = new Map<string, OlderPage>()
  // Every older page this tab got, for the use count alone.
  const got = new Set<string>()
  // The pages being read from the server, each marked once a write naming it lands. Only that one stales it: a scrolling
  // page sends writes that name nothing (`threads.seen`, `docklayout.set`) during every page it reads.
  const reading = new Set<{ readonly page: OlderPage; lost: boolean }>()

  const remove = (keys: ReadonlyArray<string>) =>
    Effect.suspend(() => {
      for (const key of keys) held.delete(key)
      return store.remove(keys)
    })
  // A write naming the pages, or a view's `invalidate`: the matching pages leave the device, and one in flight is not kept.
  const stale = (named: { readonly operations: ReadonlyArray<string> | undefined; readonly where?: InvalidateWhere }) =>
    Effect.suspend(() => {
      if (named.operations === undefined || !named.operations.some(pattern => Invalidation.matches(pages, pattern))) return Effect.void
      for (const flight of reading) if (Invalidation.holds(flight.page, named.where)) flight.lost = true

      return remove(Array.from(held).flatMap(([key, page]) => (Invalidation.holds(page, named.where) ? [key] : [])))
    })
  // A device row is the participant's alone: another account signed in on the same browser never draws it.
  const threadKey = (thread: string) => `${client.participant.installation ?? ''}\u0000${client.participant.id}\u0000${thread}\u0000`
  // The thread is no longer the participant's to keep: its pages leave the device and this tab's memory, so the next read
  // of one is the server's answer, a refusal included.
  const dropThread = (thread: string) => {
    const named = { operations: [pages], where: { thread } }
    return stale(named).pipe(
      Effect.andThen(client.invalidate?.(named) ?? Effect.void),
      Effect.andThen(store.removeThread({ prefix: threadKey(thread), participant: client.participant, thread })),
    )
  }
  // Only a kept read of a thread's page below a cursor, answered by the server alone (no pin, no correlation).
  const pageOf = (read: { readonly operation: string; readonly input: unknown; readonly options: RequestOptions | undefined }) =>
    read.operation === pages && read.options?.keep === true && read.options.correlationId === undefined && read.options.pin === undefined
      ? // Everything the read asks for is in the key: the page at a position is not the one message read whole there.
        Option.map(Schema.decodeUnknownOption(OlderPage)(read.input), page => ({ ...page, key: `${threadKey(page.thread)}${JSON.stringify(read.input)}` }))
      : Option.none()
  // Signed out, or a refused token: nothing of the participant stays on the device.
  const forget = Effect.andThen(
    Effect.sync(() => held.clear()),
    store.clear,
  )
  const clearRefused = (error: unknown) => (Predicate.isTagged(error, 'Unauthenticated') ? forget : Effect.void)
  const throughDevice = <A, E>(read: {
    readonly page: OlderPage
    readonly decode: (value: Schema.Json) => Effect.Effect<Option.Option<A>>
    readonly encode: (value: A) => Effect.Effect<Option.Option<Schema.Json>>
    readonly server: Effect.Effect<A, E>
  }) =>
    Effect.gen(function* () {
      const key = read.page.key
      const from = yield* Clock.currentTimeMillis
      const record = (source: PageSource) =>
        Effect.map(Clock.currentTimeMillis, at => {
          options.record?.({ source: got.has(key) ? 'again' : source, millis: at - from, at })
          got.add(key)
        })
      let source: PageSource = 'server'
      const asked = { participant: client.participant, thread: read.page.thread }
      const onDevice = yield* Effect.flatMap(store.get(key), Option.match({ onNone: () => Effect.succeedNone, onSome: read.decode }))
      if (Option.isSome(onDevice)) {
        // Asked of the server before every draw: access taken away a second ago must not show the page once more.
        const verdict = yield* store.admits({ ...asked, fresh: true })
        if (verdict === 'keeps') {
          held.set(key, read.page)
          yield* record('device')
          return onDevice.value
        }
        // No answer: the page is not drawn, and stays for the next time the server says it may be.
        if (verdict === 'drops') yield* dropThread(read.page.thread)
        source = verdict === 'drops' ? 'refused' : 'unanswered'
      }
      const flight = { page: read.page, lost: false }
      reading.add(flight)
      const answer = yield* Effect.onError(read.server, () => Effect.sync(() => reading.delete(flight)))
      yield* record(source)
      const keepIt = Effect.gen(function* () {
        if ((yield* store.admits(asked)) !== 'keeps') return
        const value = yield* read.encode(answer)
        // A write naming the page while it was read, or while `admits` ran, made the answer stale.
        if (flight.lost || Option.isNone(value)) return
        held.set(key, read.page)
        yield* store.put(key, value.value)
      })
      yield* Effect.forkIn(
        Effect.ensuring(
          keepIt,
          Effect.sync(() => reading.delete(flight)),
        ),
        scope,
      )

      return answer
    })

  const persisting: TransportClient = {
    ...client,
    invoke: (operation, input, requestOptions) =>
      Effect.gen(function* () {
        if (operation.kind !== 'query') yield* stale({ operations: operation.invalidates })
        const page = pageOf({ operation: operation.id, input, options: requestOptions })
        const server = client.invoke(operation, input, requestOptions)
        if (Option.isNone(page)) return yield* server
        const codec = Codecs.json(operation.output)

        return yield* throughDevice({
          page: page.value,
          decode: value => Effect.option(Schema.decodeUnknownEffect(codec)(value)),
          encode: value => Effect.option(Schema.encodeUnknownEffect(codec)(value)),
          server,
        })
      }).pipe(Effect.tapError(clearRefused)),
    invokeById: (operation, input, requestOptions) =>
      Effect.gen(function* () {
        if (requestOptions?.readOnly !== true) yield* stale({ operations: requestOptions?.invalidates })
        const page = pageOf({ operation, input, options: requestOptions })
        const server = client.invokeById(operation, input, requestOptions)
        if (Option.isNone(page)) return yield* server

        return yield* throughDevice({ page: page.value, decode: Effect.succeedSome, encode: Effect.succeedSome, server })
      }).pipe(Effect.tapError(clearRefused)),
    // The live thread is refused, or cut when a share or a membership changes: what this participant kept of it goes too.
    stream: (operation, input, streamOptions) =>
      client
        .stream(operation, input, streamOptions)
        .pipe(
          Stream.tapError(error =>
            operation.id === liveThread && Predicate.isTagged(error, 'OperationDenied')
              ? Option.match(decodeThread(input), { onNone: () => Effect.void, onSome: ({ thread }) => dropThread(thread) })
              : Effect.void,
          ),
        ),
    invalidate: named => Effect.andThen(stale(named), client.invalidate?.(named) ?? Effect.void),
    forget,
  }

  return persisting
})
