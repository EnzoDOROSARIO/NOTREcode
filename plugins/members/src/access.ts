import {
  contribute,
  contributeEach,
  CurrentInvocation,
  type EachContribution,
  type Invocation,
  invoke,
  isStreamingOperation,
  type Kernel,
  OperationDenied,
  type Participant,
  Verdict,
  whenLoaded,
  withInvocation,
} from '@maocode/kernel'
import { type EventBusShape, EventTopic } from '@maocode/events-bus'
import { runsGet, runsList } from '@maocode/runs/contracts'
import { type Thread, type ThreadsEvent, threadsGet, threadsList, threadsSearch, threadsWatch } from '@maocode/threads/contracts'
import { Clock, Effect, Option, Ref, Schema, Stream } from 'effect'
import { MembersFailure, type Right, type Visibility } from './contracts.ts'
import { type Decision, Policy, type Snapshot, type ThreadFacts } from './policy.ts'
import type { MembersStore } from './store.ts'

/** Published after every membership or sharing change, so guards in every process re-read and live subscriptions re-check. */
export const changesTopic = EventTopic.make({ name: 'members.changes', schema: Schema.Struct({ at: Schema.Number }) })

/**
 * The guards' own lookups (`threads.get`, `runs.get`) run as this participant, recognized by identity: a guard that
 * looked up a thread through a guarded operation would otherwise recurse into itself. A token cannot forge it, since
 * the object never leaves this process.
 */
const lookup: Participant = { id: 'members:lookup', kind: 'service' }
const asLookup = withInvocation({ participant: lookup, scope: {}, correlationId: 'members-lookup' })

const factsLimit = 10_000

/** Feeds and lists that span many threads: without a thread in the input they are filtered per element instead of refused. */
const filteredWhenUnscoped = new Set(['runs.list', 'runs.watch', 'agent.events'])

export interface CachedSnapshot {
  readonly snapshot: Snapshot
  readonly at: number
}

/** The state guards share across generations of one database: the cached snapshot and what they learned about threads and runs. */
export interface AccessState {
  readonly bus: EventBusShape
  readonly cache: Ref.Ref<CachedSnapshot | undefined>
  readonly threads: Map<string, ThreadFacts>
  readonly runs: Map<string, string | null>
}

const remember = <V>(map: Map<string, V>, key: string, value: V) => {
  if (map.size >= factsLimit) {
    const oldest = map.keys().next()
    if (oldest.done !== true) map.delete(oldest.value)
  }
  map.set(key, value)
  return value
}

const threadResource = /^mao:\/\/z[1-9A-HJ-NP-Za-km-z]+\/thread\/([^/]+)$/
const localThreadOf = (thread: string) => threadResource.exec(thread)?.[1] ?? thread

const Target = Schema.Struct({
  thread: Schema.optionalKey(Schema.String),
  /** `capabilities.grant`: the federation resource a capability covers. */
  resource: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  runId: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
})
type Target = typeof Target.Type
const decodeTarget = Schema.decodeUnknownOption(Target)

const Element = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  runId: Schema.optionalKey(Schema.String),
})
const decodeElement = Schema.decodeUnknownOption(Element)

const unavailable = (what: string) =>
  new MembersFailure({
    reason: 'storage',
    message: `membership could not ${what}`,
    hint: 'Retry; if it keeps failing, check that the threads and runs plugins are healthy (mao doctor).',
  })

export interface AccessOptions {
  readonly state: AccessState
  readonly store: MembersStore
  readonly installationOwners: ReadonlySet<string>
  readonly defaultVisibility: Visibility
  readonly cacheMillis: number
  /** Operation id → the right it needs on the thread it names. */
  readonly operationRights: Readonly<Record<string, Right>>
}

/** The guards, filters and revocation watches that enforce membership on thread, message, agent and run operations. */
export const makeAccess = (options: AccessOptions) => {
  const state = options.state

  const current: Effect.Effect<Snapshot, MembersFailure> = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const cached = yield* Ref.get(state.cache)
    if (cached !== undefined && now - cached.at < options.cacheMillis) return cached.snapshot
    const snapshot = yield* options.store.snapshot
    yield* Ref.set(state.cache, { snapshot, at: now })
    return snapshot
  })

  const invalidate = Ref.set(state.cache, undefined)

  /** After a write: this process decides on fresh state at once, other processes on the next bus delivery. */
  const changed = Effect.gen(function* () {
    yield* invalidate
    yield* state.bus.publish(changesTopic, { at: yield* Clock.currentTimeMillis })
  })

  const factsOfThread = (thread: Thread): ThreadFacts =>
    remember(state.threads, thread.id, { id: thread.id, project: thread.project, createdBy: thread.createdBy.id })

  /**
   * `undefined` when no such thread exists here (the operation itself then fails with its own not-found error). A
   * federation resource id (`mao://<owner>/thread/<id>`) is decided on the local thread it names, so a peer's call and
   * a grant on the resource get the same rights as the local id.
   */
  const factsOf = (named: string): Effect.Effect<ThreadFacts | undefined, MembersFailure, Kernel> => {
    const thread = localThreadOf(named)
    const known = state.threads.get(thread)
    if (known !== undefined) return Effect.succeed(known)
    return invoke(threadsGet, { thread }).pipe(
      asLookup,
      Effect.map(factsOfThread),
      Effect.catch(error =>
        error._tag === 'ThreadNotFound' || error._tag === 'ResolutionError' ? Effect.succeed(undefined) : Effect.fail(unavailable(`read thread ${thread}`)),
      ),
    )
  }

  const threadOfRun = (runId: string): Effect.Effect<string | null | undefined, MembersFailure, Kernel> => {
    if (state.runs.has(runId)) return Effect.succeed(state.runs.get(runId))
    return invoke(runsGet, { runId }).pipe(
      asLookup,
      Effect.map(run => remember(state.runs, runId, run.threadId)),
      Effect.catch(error =>
        error._tag === 'RunNotFound' || error._tag === 'ResolutionError' ? Effect.succeed(undefined) : Effect.fail(unavailable(`read run ${runId}`)),
      ),
    )
  }

  const subjectOf = (invocation: Invocation) => Policy.subjectOf(invocation.participant).id

  const decide = (options_: {
    readonly snapshot: Snapshot
    readonly invocation: Invocation
    readonly operation: string
    readonly right: Right | undefined
    readonly thread: ThreadFacts | undefined
    readonly project: string | null
  }): Decision =>
    Policy.decide({
      snapshot: options_.snapshot,
      subject: subjectOf(options_.invocation),
      installationOwners: options.installationOwners,
      operation: options_.operation,
      right: options_.right,
      thread: options_.thread,
      project: options_.project,
      defaultVisibility: options.defaultVisibility,
    })

  /** Whether the call skips every check: no organization exists yet, or the caller owns the installation. */
  const exempt = (snapshot: Snapshot, invocation: Invocation) =>
    invocation.participant === lookup || !Policy.enforced(snapshot) || options.installationOwners.has(subjectOf(invocation))

  /** The thread a call names (directly or through its run) and its project; `missing` when the named thread or run does not exist. */
  const targetOf = (decoded: Target | undefined, invocation: Invocation) =>
    Effect.gen(function* () {
      const resource = decoded?.resource === undefined || !threadResource.test(decoded.resource) ? undefined : decoded.resource
      const named = decoded?.thread ?? decoded?.threadId ?? resource
      const runId = decoded?.runId
      const threadId = named ?? (runId === undefined ? undefined : yield* threadOfRun(runId))
      const thread = threadId === undefined || threadId === null ? undefined : yield* factsOf(threadId)
      const missing = (runId !== undefined && threadId === undefined) || (typeof threadId === 'string' && thread === undefined)
      return { thread, missing, project: thread?.project ?? decoded?.project ?? invocation.scope.project ?? null }
    })

  const denied = (operation: string, reason: string) =>
    new OperationDenied({
      operationId: operation,
      reason,
      by: 'members/access',
      hint: 'Ask an owner or admin of the organization for access (mao members add / mao threads share), then retry.',
    })

  const admit = (operation: string, right: Right) => (decoded: Target | undefined) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      if (invocation.participant === lookup) return Verdict.allow
      const snapshot = yield* current
      if (exempt(snapshot, invocation)) return Verdict.allow
      const target = yield* targetOf(decoded, invocation)
      if (target.missing || (target.thread === undefined && filteredWhenUnscoped.has(operation))) return Verdict.allow
      const decision = decide({ snapshot, invocation, operation, right, thread: target.thread, project: target.project })
      return decision.allowed ? Verdict.allow : Verdict.deny(decision.reason)
    }).pipe(
      Effect.catch(error => Effect.succeed(Verdict.deny(`${error.message}; refused rather than risk showing a thread to the wrong person. ${error.hint}`))),
    )

  /** Whether the caller may read what one feed element is about; an element about no thread (a lag notice) always passes. */
  const visible = (options_: { readonly element: unknown; readonly invocation: Invocation; readonly operation: string }) =>
    Effect.gen(function* () {
      const snapshot = yield* current
      if (exempt(snapshot, options_.invocation)) return true
      const element = Option.getOrUndefined(decodeElement(options_.element))
      if (element?._tag === 'Lagged') return true
      const threadId = element?.threadId ?? (element?.runId === undefined ? undefined : yield* threadOfRun(element.runId))
      const thread = threadId === undefined || threadId === null ? undefined : yield* factsOf(threadId)
      if (typeof threadId === 'string' && thread === undefined) return false
      return decide({ snapshot, invocation: options_.invocation, operation: options_.operation, right: 'read', thread, project: thread?.project ?? null })
        .allowed
    }).pipe(Effect.orElseSucceed(() => false))

  const readableFacts = (options_: { readonly facts: ThreadFacts; readonly snapshot: Snapshot; readonly invocation: Invocation; readonly operation: string }) =>
    exempt(options_.snapshot, options_.invocation) ||
    decide({
      snapshot: options_.snapshot,
      invocation: options_.invocation,
      operation: options_.operation,
      right: 'read',
      thread: options_.facts,
      project: options_.facts.project,
    }).allowed

  const readableThread = (options_: { readonly thread: Thread; readonly snapshot: Snapshot; readonly invocation: Invocation; readonly operation: string }) =>
    readableFacts({ facts: factsOfThread(options_.thread), snapshot: options_.snapshot, invocation: options_.invocation, operation: options_.operation })

  /**
   * A live subscription to one thread: it ends with `OperationDenied` as soon as a membership or sharing change takes
   * the caller's right away. The change feed is opened before the inner stream, so no change between the admit check
   * and the first element is missed.
   */
  const scopedWatch = <A, E, R>(options_: {
    readonly next: Stream.Stream<A, E, R>
    readonly invocation: Invocation
    readonly operation: string
    readonly right: Right
    readonly thread: ThreadFacts
  }) =>
    Effect.gen(function* () {
      const changes = yield* state.bus.subscribe(changesTopic)
      const recheck = Effect.gen(function* () {
        yield* invalidate
        const snapshot = yield* current
        if (exempt(snapshot, options_.invocation)) return { allowed: true } satisfies Decision
        return decide({
          snapshot,
          invocation: options_.invocation,
          operation: options_.operation,
          right: options_.right,
          thread: options_.thread,
          project: options_.thread.project,
        })
      }).pipe(Effect.mapError(error => denied(options_.operation, error.message)))
      const cut = changes.pipe(
        Stream.runForEach(() =>
          Effect.flatMap(recheck, decision => (decision.allowed ? Effect.void : Effect.fail(denied(options_.operation, decision.reason)))),
        ),
        Effect.andThen(Effect.never),
      )
      return options_.next.pipe(Stream.interruptWhen(cut))
    })

  /** A feed over many threads (`runs.watch`, `agent.events` without a filter): only elements the caller may read. */
  const filteredFeed = <A, E, R>(options_: { readonly next: Stream.Stream<A, E, R>; readonly invocation: Invocation; readonly operation: string }) =>
    options_.next.pipe(Stream.filterEffect(element => visible({ element, invocation: options_.invocation, operation: options_.operation })))

  const watchStream =
    (operation: string, right: Right): EachContribution['build'] =>
    () => ({
      phase: 'around',
      name: `watch-${operation}`,
      band: 'policy',
      wrap: next => input =>
        Stream.unwrap(
          Effect.gen(function* () {
            // Selected for streaming operations only, so the erased `next` always returns a stream.
            const opened = next(input)
            const inner = Stream.isStream(opened) ? opened : Stream.fromEffect(opened)
            const invocation = yield* CurrentInvocation
            if (invocation.participant === lookup) return inner
            const target = yield* targetOf(Option.getOrUndefined(decodeTarget(input)), invocation).pipe(
              Effect.mapError(error => denied(operation, error.message)),
            )
            if (target.thread !== undefined) return yield* scopedWatch({ next: inner, invocation, operation, right, thread: target.thread })
            return filteredFeed({ next: inner, invocation, operation })
          }),
        ),
    })

  const isGuarded = (operation: string) => Object.hasOwn(options.operationRights, operation)
  const rightOf = (operation: string): Right => options.operationRights[operation] ?? 'read'

  const contributions: ReadonlyArray<EachContribution> = [
    contributeEach({
      select: operation => isGuarded(operation.id),
      build: operation => ({
        phase: 'admit',
        name: `admit-${operation.id}`,
        guard: input => admit(operation.id, rightOf(operation.id))(Option.getOrUndefined(decodeTarget(input))),
      }),
    }),
    contributeEach({
      select: operation => isGuarded(operation.id) && isStreamingOperation(operation),
      build: operation => watchStream(operation.id, rightOf(operation.id))(operation),
    }),
    whenLoaded(
      contribute(threadsList).finalize({
        name: 'filter-threads-list',
        band: 'policy',
        map: output =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const snapshot = yield* current
            return { ...output, threads: output.threads.filter(thread => readableThread({ thread, snapshot, invocation, operation: threadsGet.id })) }
          }).pipe(Effect.orElseSucceed(() => ({ ...output, threads: [] }))),
      }),
    ),
    whenLoaded(
      contribute(threadsSearch).finalize({
        name: 'filter-threads-search',
        band: 'policy',
        map: output =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const snapshot = yield* current
            return { hits: output.hits.filter(hit => readableThread({ thread: hit.thread, snapshot, invocation, operation: threadsGet.id })) }
          }).pipe(Effect.orElseSucceed(() => ({ hits: [] }))),
      }),
    ),
    whenLoaded(
      contribute(runsList).finalize({
        name: 'filter-runs-list',
        band: 'policy',
        map: (output, input) =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            if (input.threadId !== undefined) return output
            return yield* Effect.filter(output, run => visible({ element: run, invocation, operation: runsGet.id }))
          }),
      }),
    ),
    whenLoaded(
      contribute(threadsWatch).around({
        name: 'filter-threads-watch',
        band: 'policy',
        wrap: next => input =>
          Stream.unwrap(
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              if (invocation.participant === lookup) return next(input)
              const changes = yield* state.bus.subscribe(changesTopic)
              const delivered = new Set<string>()
              const readable = (thread: Thread) =>
                Effect.map(current, snapshot => readableThread({ thread, snapshot, invocation, operation: threadsGet.id })).pipe(
                  Effect.orElseSucceed(() => false),
                )
              const filtered = next(input).pipe(
                Stream.mapEffect((event): Effect.Effect<ReadonlyArray<ThreadsEvent>> =>
                  Effect.gen(function* () {
                    if (event._tag === 'Snapshot') {
                      const threads = yield* Effect.filter(event.threads, readable)
                      delivered.clear()
                      for (const thread of threads) delivered.add(thread.id)
                      return [{ _tag: 'Snapshot' as const, threads }]
                    }
                    if (event._tag === 'Removed') {
                      delivered.delete(event.thread)
                      return [event]
                    }
                    if (yield* readable(event.thread)) {
                      delivered.add(event.thread.id)
                      return [event]
                    }
                    if (!delivered.delete(event.thread.id)) return []
                    return [{ _tag: 'Removed' as const, thread: event.thread.id }]
                  }),
                ),
                Stream.flatMap(events => Stream.fromIterable(events)),
              )
              // A change that takes a thread away removes it from this list at once, without waiting for the thread to change.
              const revoked = changes.pipe(
                Stream.mapEffect(() =>
                  Effect.gen(function* () {
                    yield* invalidate
                    const snapshot = yield* current
                    const lost = yield* Effect.filter([...delivered], id =>
                      Effect.map(factsOf(id), facts => facts !== undefined && !readableFacts({ facts, snapshot, invocation, operation: threadsGet.id })),
                    )
                    for (const id of lost) delivered.delete(id)
                    return lost.map(thread => ({ _tag: 'Removed' as const, thread }))
                  }).pipe(Effect.orElseSucceed(() => [])),
                ),
                Stream.flatMap(removed => Stream.fromIterable(removed)),
              )
              return Stream.merge(filtered, revoked, { haltStrategy: 'left' })
            }),
          ),
      }),
    ),
  ]

  return { current, changed, invalidate, factsOf, subjectOf, exempt, contributions, lookup: asLookup }
}
