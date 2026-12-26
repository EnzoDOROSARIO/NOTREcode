import { type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { Effect, Option, Schema } from 'effect'
import type { Right } from './contracts.ts'
import { beyondThread, makeThreadGuards, namesNone, type Needs, type ThreadGuardsOptions, type Who } from './thread-guards.ts'
import { type Name, TriggerNames, TriggerRow } from './trigger-reads.ts'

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
/** One answer for a run nobody knows and for one the caller may not see, so the answer tells nobody which runs exist. */
export const hiddenRun = (run: string) => Verdict.deny(`there is no run ${run} you may name here; \`notre runs list\` shows the ones you read`)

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
export const makeThreadWrites = (options: ThreadGuardsOptions): ReadonlyArray<EachContribution> => {
  const { administers } = options
  const { judge, worst, guarded, lookedUp, known, calling, asReader } = makeThreadGuards(options)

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
