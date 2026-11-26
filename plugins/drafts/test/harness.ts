import * as NodeServices from '@effect/platform-node/NodeServices'
import { CurrentInvocation, type Invocation, type KernelShape, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Layer, Path, type PlatformError, Queue, Result, type Scope, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import type { SqlError } from 'effect/sql/SqlError'
import type { SqlClient } from 'effect/sql'
import * as Y from 'yjs'
import {
  type DraftEvent,
  draftsCreate,
  draftsCursor,
  draftsGet,
  draftsOpen,
  draftsRemove,
  draftsSnapshot,
  draftsUpdate,
  draftsWatch,
} from '../src/contracts.ts'

/** A fresh SQLite file per test; scoped to the test that created it. */
const temporaryDatabaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'drafts.db')
}).pipe(Effect.provide(NodeServices.layer))

export const database = Layer.unwrap(Effect.map(temporaryDatabaseFile, (filename: string) => node({ filename })))

/** A connection to a file the test chose, so a second kernel can reopen the same drafts. */
export const databaseAt = (filename: string): Layer.Layer<SqlClient.SqlClient, SqlError> => node({ filename })

/** Runs `use` on a fresh database file that stays on disk for the whole effect, including any kernel restarted on it. */
export const withDatabaseFile = <A, E>(use: (filename: string) => Effect.Effect<A, E, Scope.Scope>): Effect.Effect<A, E | PlatformError.PlatformError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return yield* use(path.join(yield* fs.makeTempDirectoryScoped(), 'drafts.db'))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

export const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }
export const bob: Invocation = { participant: { id: 'bob', kind: 'human' }, scope: {}, correlationId: 'corr-bob' }

export const createDraft = (kernel: KernelShape, input: typeof draftsCreate.input.Type = {}, as: Invocation = alice) =>
  kernel.invoke(draftsCreate, input).pipe(withInvocation(as))

/** Opens the thread's shared composer draft; the same call an editor makes when it binds to the thread. */
export const openComposer = (kernel: KernelShape, thread: string, as: Invocation = alice) =>
  kernel.invoke(draftsOpen, { thread, purpose: 'composer' }).pipe(withInvocation(as))

/** Announces one caret, as a client sends it on a keystroke or a selection change. */
export const sendCursor = (kernel: KernelShape, input: typeof draftsCursor.input.Type, as: Invocation = alice) =>
  kernel.invoke(draftsCursor, input).pipe(withInvocation(as))

export const getDraft = (kernel: KernelShape, draft: string, as: Invocation = alice) => kernel.invoke(draftsGet, { draftId: draft }).pipe(withInvocation(as))

export const updateDraft = (kernel: KernelShape, input: typeof draftsUpdate.input.Type, as: Invocation = alice) =>
  kernel.invoke(draftsUpdate, input).pipe(withInvocation(as))

export const snapshotDraft = (kernel: KernelShape, draft: string, as: Invocation = alice) =>
  kernel.invoke(draftsSnapshot, { draftId: draft }).pipe(withInvocation(as))

export const removeDraft = (kernel: KernelShape, draft: string, as: Invocation = alice) =>
  kernel.invoke(draftsRemove, { draftId: draft, confirm: true }).pipe(withInvocation(as))

const decode = (base64: string): Uint8Array => {
  const decoded = Base64.decode(base64)
  if (Result.isFailure(decoded)) throw new Error('expected base64 bytes')
  return decoded.success
}

/** One editor: a real Yjs document that records the deltas its own transactions produce, as a client would send them. */
export interface TestClient {
  readonly doc: Y.Doc
  /** The deltas since the last drain, base64, oldest first: exactly what `drafts.update` takes. */
  readonly drain: () => ReadonlyArray<string>
  readonly text: () => string
  readonly title: () => string
  readonly insert: (index: number, value: string) => void
  readonly append: (value: string) => void
  readonly rename: (title: string) => void
  /** Applies state or update bytes, as a reconnecting client does. */
  readonly apply: (base64: string) => void
  readonly close: () => void
}

export const clientFrom = (state: string): TestClient => {
  const doc = new Y.Doc()
  const updates: Array<string> = []
  doc.on('update', (update: Uint8Array) => {
    updates.push(Base64.encode(update))
  })
  Y.applyUpdate(doc, decode(state))
  updates.length = 0
  return {
    doc,
    drain: () => {
      const drained = [...updates]
      updates.length = 0
      return drained
    },
    text: () => doc.getText('text').toString(),
    title: () => {
      const value = doc.getMap('meta').get('title')
      return typeof value === 'string' ? value : ''
    },
    insert: (index, value) => doc.getText('text').insert(index, value),
    append: value => doc.getText('text').insert(doc.getText('text').length, value),
    rename: title => doc.getMap('meta').set('title', title),
    apply: base64 => Y.applyUpdate(doc, decode(base64)),
    close: () => doc.destroy(),
  }
}

/** Pushes every delta a client produced, in order, so the merge arrives as the client sent it. */
export const push = (kernel: KernelShape, draft: string, client: TestClient, as: Invocation = alice) =>
  Effect.forEach(client.drain(), update => updateDraft(kernel, { draftId: draft, update }, as), { discard: true })

/** Opens a subscription for the test's scope and hands back the first event plus a taker for the rest. */
const open = <A>(stream: Stream.Stream<A, unknown>, as: Invocation) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<A, unknown>()
    yield* stream.pipe(
      Stream.provideService(CurrentInvocation, as),
      Stream.runForEach(event => Queue.offer(events, event)),
      Effect.catch(error => Queue.fail(events, error)),
      Effect.forkScoped,
    )
    return { first: yield* Queue.take(events), next: Queue.take(events) }
  })

export const watchDraft = (
  kernel: KernelShape,
  input: { readonly draftId: string; readonly after?: number; readonly session?: string },
  as: Invocation = alice,
) => open<DraftEvent>(kernel.stream(draftsWatch, input), as)

/** Takes events until one matches; a missing event fails the test by timing out on the test's own timeout. */
export const takeUntil = <A, E>(take: Effect.Effect<A, E>, predicate: (value: A) => boolean): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    while (true) {
      const value = yield* take
      if (predicate(value)) return value
    }
  })
