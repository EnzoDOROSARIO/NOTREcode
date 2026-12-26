import { contributeEach, type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { threadsGet } from '@notrecode/threads/contracts'
import { Effect, Option, Schema } from 'effect'
import type { MembersFailure, Right } from './contracts.ts'
import type { Decision, Snapshot, ThreadFacts } from './policy.ts'
import { type Name, TriggerNames, TriggerRow } from './trigger-reads.ts'

interface Who {
  readonly snapshot: Snapshot
  readonly invocation: Invocation
}

/** What the members guards already know how to answer (`makeAccess`): this file decides nothing on its own. */
export interface ThreadWritesOptions {
  readonly current: Effect.Effect<Snapshot, MembersFailure>
  readonly exempt: (snapshot: Snapshot, invocation: Invocation) => boolean
  readonly administers: (who: Who) => boolean
  /** Whether a server job acts for nobody: no person's rights apply to it. */
  readonly actsForNobody: (invocation: Invocation) => Effect.Effect<boolean>
  readonly decide: (
    options: Who & { readonly operation: string; readonly right: Right; readonly thread: ThreadFacts; readonly project: string | null },
  ) => Decision
  readonly factsOf: (thread: string) => Effect.Effect<ThreadFacts | undefined, MembersFailure, Kernel>
  readonly threadOfRun: (run: string) => Effect.Effect<string | null | undefined, MembersFailure, Kernel>
  readonly asLookup: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

interface Needs {
  readonly operation: string
  readonly right: Right
}

/** What a trigger does: the threads and runs its action names, and the ones its source watches. */
interface Armed {
  readonly acts: ReadonlyArray<Name>
  readonly watches: ReadonlyArray<Name>
}

const Named = Schema.Struct({ id: Schema.String })
const TriggerChange = Schema.Struct({ id: Schema.String, source: Schema.optionalKey(Schema.Json), action: Schema.optionalKey(Schema.Json) })
const Wake = Schema.Struct({ threadId: Schema.optionalKey(Schema.String), on: Schema.String, target: Schema.optionalKey(Schema.String) })
const MaybeThread = Schema.Struct({ threadId: Schema.optionalKey(Schema.String) })
const Links = Schema.Struct({ threadId: Schema.optionalKey(Schema.String), nodes: Schema.Array(Schema.String), root: Schema.optionalKey(Schema.String) })
const Capture = Schema.Struct({ thread: Schema.optionalKey(Schema.String) })
const AskNamed = Schema.Struct({ id: Schema.String, into: Schema.optionalKey(Schema.String), root: Schema.optionalKey(Schema.String) })
const AsksNamed = Schema.Struct({ ids: Schema.optionalKey(Schema.Array(Schema.String)), root: Schema.optionalKey(Schema.String) })
const Stack = Schema.Struct({ units: Schema.Array(Schema.Struct({ thread: Schema.String })) })
const ReviewNamed = Schema.Struct({ reviewId: Schema.String })

const Delegated = Schema.Struct({ children: Schema.Array(Schema.Struct({ runId: Schema.String, threadId: Schema.String })) })
const AskRow = Schema.Struct({ path: Schema.String, threads: Schema.Array(Schema.String) })
const Entries = Schema.Array(Schema.Struct({ thread: Schema.String }))
const ReviewRow = Schema.Struct({ threadId: Schema.String })
/** The error an operation declares for an id nobody knows (`TriggerNotFound`, `ReviewNotFound`). */
const NotFound = Schema.Struct({ _tag: Schema.Literal('OperationFailed'), error: Schema.Struct({ _tag: Schema.String.check(Schema.isPattern(/NotFound$/u)) }) })
const isNotFound = Schema.is(NotFound)
/** The work files were read and hold no such ask; a read that failed says nothing of the kind. */
export const isNoAsk = Schema.is(Schema.Struct({ _tag: Schema.Literal('OperationFailed'), error: Schema.Struct({ reason: Schema.Literal('no-ask') }) }))

const beyondThread = Verdict.deny('this holds beyond one thread, so only an owner or admin of the organization changes it')
const namesNone = Verdict.deny(
  'this names no thread it acts in, so only an owner or admin of the organization may do it. Name a thread you may steer, then try again.',
)
const unread = Verdict.deny('what this call changes could not be read, so nothing was changed. Try again.')
const hiddenThread = (thread: string) => Verdict.deny(`there is no thread ${thread} you may change; \`notre threads list\` shows the ones you read`)
const hiddenRun = (run: string) => Verdict.deny(`there is no run ${run} you may name here; \`notre runs list\` shows the ones you read`)

/** What an action names stands where it acts; one that acts in what its source saw acts in every thread the source watches. */
const armedBy = ({ source, action }: Pick<TriggerRow, 'source' | 'action'>): Armed => {
  const named = TriggerNames.namedIn(action)
  const watched = TriggerNames.namedIn(source).filter(name => !TriggerNames.isTemplate(name))
  const acts = named.filter(name => !TriggerNames.isTemplate(name))

  return acts.length < named.length ? { acts: [...acts, ...watched], watches: [] } : { acts, watches: watched }
}

/**
 * Changing what a thread plans, when it wakes, its workspace, its asks or its reviews needs the right to do so in that
 * thread. The operations here name a trigger, an ask, a review or a queued landing, or take the calling thread when they
 * name none, so the thread is looked up; the ones that always name it are guarded by `defaultOperationRights` alone.
 * Whoever may not read the thread gets the answer of an id that does not exist. Selected by id: members depends on none
 * of these plugins.
 */
export const makeThreadWrites = (options: ThreadWritesOptions): ReadonlyArray<EachContribution> => {
  const { administers, factsOf } = options
  const allows = (who: Who, thread: ThreadFacts, needs: Needs) => options.decide({ ...who, ...needs, thread, project: thread.project })
  const asReader: Needs = { operation: threadsGet.id, right: 'read' }

  const judge = (who: Who, thread: string, needs: Needs, hidden: Verdict = hiddenThread(thread)) =>
    Effect.gen(function* () {
      const facts = yield* factsOf(thread)
      // Nobody can say any more who may change a thread that is gone; only an owner, who never gets here, still does.
      if (facts === undefined) return hidden
      const decision = allows(who, facts, needs)

      if (decision.allowed) return Verdict.allow
      return allows(who, facts, asReader).allowed ? Verdict.deny(decision.reason) : hidden
    })
  const worst = <R>(verdicts: ReadonlyArray<Effect.Effect<Verdict, unknown, R>>) =>
    Effect.map(Effect.all(verdicts, { concurrency: 4 }), each => each.find(verdict => verdict._tag !== 'Allow') ?? Verdict.allow)

  /** One guard: whoever no check applies to passes, and a check that cannot be made refuses. */
  const guarded = <A>(id: string, input: Schema.Codec<A, unknown>, check: (call: A, who: Who) => Effect.Effect<Verdict, unknown, Kernel>): EachContribution => {
    const decode = Schema.decodeUnknownEffect(input)
    return contributeEach({
      select: operation => operation.id === id,
      build: () => ({
        phase: 'admit',
        name: `admit-thread-of-${id}`,
        guard: call =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const snapshot = yield* options.current
            if (options.exempt(snapshot, invocation) || (yield* options.actsForNobody(invocation))) return Verdict.allow

            return yield* check(yield* decode(call), { snapshot, invocation })
          }).pipe(Effect.catch(() => Effect.succeed(unread))),
      }),
    })
  }
  const lookedUp = <A>(operation: string, input: Schema.Json, answer: Schema.Codec<A, unknown>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel

      return yield* kernel.invokeEncoded(operation, input).pipe(options.asLookup, Effect.flatMap(Schema.decodeUnknownEffect(answer)))
    })
  /** None for an id nobody knows: the operation says so itself. Any other failure refuses the call. */
  const known = <A>(found: Effect.Effect<A, unknown, Kernel>) =>
    found.pipe(
      Effect.asSome,
      Effect.catch(error => (isNotFound(error) || isNoAsk(error) ? Effect.succeed(Option.none<A>()) : Effect.fail(error))),
    )

  /**
   * The thread of a run: its own, or the one a subagent was given that has not started yet, whose report is armed before
   * it runs. `null` when it has none, `undefined` when nobody knows the run.
   */
  const threadOf = ({ kind, id }: Name) =>
    Effect.gen(function* () {
      if (kind === 'thread') return id
      const thread = yield* options.threadOfRun(id)
      if (thread !== undefined) return thread
      const { children } = yield* lookedUp('delegation.lineage', { runIds: [id] }, Delegated).pipe(Effect.orElseSucceed(() => ({ children: [] })))

      return children.find(child => child.runId === id)?.threadId
    })

  /** `steer` in every thread it acts in, `read` in every other thread it names; one that acts in none is the organization's. */
  const arms = (who: Who, operation: string, { acts, watches }: Armed, hidden?: Verdict) =>
    Effect.gen(function* () {
      const steers: Needs = { operation, right: 'steer' }
      const judged = (names: ReadonlyArray<Name>, needs: Needs) =>
        Effect.forEach(names, name =>
          Effect.map(threadOf(name), thread => {
            if (thread === undefined) return Effect.succeed(hidden ?? hiddenRun(name.id))
            return thread === null ? undefined : judge(who, thread, needs, hidden ?? (name.kind === 'run' ? hiddenRun(name.id) : undefined))
          }),
        ).pipe(Effect.map(each => each.flatMap(verdict => (verdict === undefined ? [] : [verdict]))))
      const acting = yield* judged(acts, steers)
      const watching = yield* judged(watches, asReader)
      const own = acting.length > 0 || administers(who) ? Verdict.allow : namesNone

      return yield* worst([...acting, ...watching, Effect.succeed(own)])
    })
  const hiddenTrigger = (id: string) => Verdict.deny(`there is no trigger ${id} you may change; \`notre triggers list\` shows the ones you read`)
  const storedTrigger = (id: string) => known(lookedUp('triggers.get', { id }, TriggerRow))
  const changesTrigger = (operation: string) =>
    guarded(operation, TriggerChange, ({ id, source, action }, who) =>
      Effect.gen(function* () {
        const found = yield* storedTrigger(id)
        if (Option.isNone(found)) return Verdict.allow
        const stored = yield* arms(who, operation, armedBy(found.value), hiddenTrigger(id))
        if (stored._tag !== 'Allow' || (source === undefined && action === undefined)) return stored

        return yield* arms(who, operation, armedBy({ source: source ?? found.value.source, action: action ?? found.value.action }))
      }),
    )

  /** The calling thread when the call names none, as the operation itself takes it; nothing to decide without one. */
  const calling = (operation: string, named: string | undefined, who: Who, without: Verdict = Verdict.allow) => {
    const thread = named ?? who.invocation.scope.thread
    return thread === undefined ? Effect.succeed(administers(who) ? Verdict.allow : without) : judge(who, thread, { operation, right: 'steer' })
  }

  /**
   * An ask captured from a thread holds a person's message, so changing it needs the right in every thread it is linked
   * to; one linked to none is its owner's. An ask written in a plan is a line of the project's files, open to who edits them.
   */
  const onAsk = (who: Who, ask: { readonly id: string; readonly root: string | undefined }, needs: Needs) =>
    Effect.gen(function* () {
      const found = yield* known(lookedUp('workstream.asks.get', { id: ask.id, ...(ask.root === undefined ? {} : { root: ask.root }) }, AskRow))
      if (Option.isNone(found) || !found.value.path.startsWith('/')) return Verdict.allow
      const hidden = Verdict.deny(`there is no ask ^${ask.id} you may change; \`notre workstream asks list\` shows the ones you read`)
      if (found.value.threads.length === 0) return hidden

      return yield* worst(found.value.threads.map(thread => judge(who, thread, needs, hidden)))
    })

  const changesLinks = (operation: string) =>
    guarded(operation, Links, ({ threadId, nodes, root }, who) =>
      worst([calling(operation, threadId, who), ...(operation === 'workstream.link' ? nodes.map(id => onAsk(who, { id, root }, asReader)) : [])]),
    )

  const onReview = (operation: string, right: Right) =>
    guarded(operation, ReviewNamed, ({ reviewId }, who) =>
      Effect.gen(function* () {
        const found = yield* known(lookedUp('reviews.get', { reviewId }, ReviewRow))
        if (Option.isNone(found)) return Verdict.allow
        const hidden = Verdict.deny(`there is no review ${reviewId} you may change; \`notre review list\` shows the ones you read`)

        return yield* judge(who, found.value.threadId, { operation, right }, hidden)
      }),
    )

  return [
    guarded('triggers.create', Schema.Struct({ source: Schema.Json, action: Schema.Json }), (spec, who) => arms(who, 'triggers.create', armedBy(spec))),
    ...['triggers.update', 'triggers.enable', 'triggers.disable', 'triggers.remove', 'triggers.fire'].map(changesTrigger),
    guarded('wake.me', Wake, ({ threadId, on, target }, who) => {
      const woken = threadId ?? who.invocation.scope.thread
      if (woken === undefined) return Effect.succeed(Verdict.allow)
      const targets = target === undefined ? [] : target.split(',').flatMap(id => (id.trim() === '' ? [] : [id.trim()]))
      const watches = on === 'thread' || on === 'run' ? targets.map((id): Name => ({ kind: on, id })) : []

      return arms(who, 'wake.me', { acts: [{ kind: 'thread', id: woken }], watches })
    }),
    guarded('todos.write', MaybeThread, ({ threadId }, who) => calling('todos.write', threadId, who)),
    ...['workstream.link', 'workstream.unlink'].map(changesLinks),
    guarded('workstream.asks.capture', Capture, ({ thread }, who) => calling('workstream.asks.capture', thread, who, namesNone)),
    ...['merge', 'close', 'built', 'subject'].map(verb => {
      const operation = `workstream.asks.${verb}`
      return guarded(operation, AskNamed, ({ id, into, root }, who) =>
        worst([id, ...(into === undefined ? [] : [into])].map(ask => onAsk(who, { id: ask, root }, { operation, right: 'steer' }))),
      )
    }),
    guarded('workstream.asks.export', AsksNamed, ({ ids, root }, who) =>
      ids === undefined
        ? Effect.succeed(administers(who) ? Verdict.allow : beyondThread)
        : worst(ids.map(id => onAsk(who, { id, root }, { operation: 'workstream.asks.export', right: 'steer' }))),
    ),
    guarded('workspaces.stack', Stack, ({ units }, who) =>
      worst(units.map(({ thread }) => judge(who, thread, { operation: 'workspaces.stack', right: 'steer' }))),
    ),
    ...['integrations.cancel', 'integrations.retry'].map(operation =>
      guarded(operation, Named, ({ id }, who) =>
        Effect.gen(function* () {
          const entries = yield* lookedUp('integrations.list', { id, limit: 500 }, Entries)
          const hidden = Verdict.deny(`there is no integration ${id} you may change; name its thread’s, as \`notre integrations list\` prints it`)

          return yield* worst(entries.map(({ thread }) => judge(who, thread, { operation, right: 'approve' }, hidden)))
        }),
      ),
    ),
    ...['workspaces.autoLand', 'integrations.move'].map(operation =>
      guarded(operation, Schema.Unknown, (_input, who) => Effect.succeed(administers(who) ? Verdict.allow : beyondThread)),
    ),
    ...['reviews.accept', 'reviews.reject', 'reviews.requestChanges'].map(operation => onReview(operation, 'approve')),
    onReview('reviews.comment', 'comment'),
  ]
}
