import { type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { Effect, Option, Result, Schema } from 'effect'
import type { Right } from './contracts.ts'
import { beyondThread, hiddenThread, makeThreadGuards, namesNone, type Needs, type ThreadGuardsOptions, unread, type Who } from './thread-guards.ts'

const Threaded = Schema.Struct({
  thread: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
})
const Owned = Schema.Struct({ id: Schema.optionalKey(Schema.String), threadId: Schema.optionalKey(Schema.String) })
const Subscribed = Schema.Struct({ threadId: Schema.String, subscriberThreadId: Schema.optionalKey(Schema.String) })
const Child = Schema.Struct({ childThreadId: Schema.String })
const Routed = Schema.Struct({ target: Schema.Struct({ _tag: Schema.String, thread: Schema.optionalKey(Schema.String) }) })
const Moved = Schema.Struct({ project: Schema.String })
const Purged = Schema.Struct({ threads: Schema.Array(Schema.String), forks: Schema.optionalKey(Schema.Array(Schema.String)) })
const Pruned = Schema.Struct({ runIds: Schema.optionalKey(Schema.Array(Schema.String)) })
const Line = Schema.Struct({ queue: Schema.optionalKey(Schema.String), bookmark: Schema.String })
const Mirrors = Schema.Struct({ thread: Schema.optionalKey(Schema.String), channel: Schema.optionalKey(Schema.String) })
const Repository = Schema.Struct({ root: Schema.optionalKey(Schema.String), thread: Schema.optionalKey(Schema.String) })

const OfThread = Schema.Struct({ threadId: Schema.NullOr(Schema.String) })
const GoalRow = Schema.Struct({ goal: Schema.NullOr(OfThread) })
const PlanRow = Schema.Struct({ plan: Schema.NullOr(Schema.Struct({ plan: OfThread })) })
const StewardRow = Schema.Struct({ config: OfThread })
const Queued = Schema.Struct({ bookmark: Schema.String, by: Schema.NullOr(Schema.String) })
const Queue = Schema.Struct({
  entries: Schema.Array(Queued),
  open: Schema.Array(Schema.Struct({ ...Queued.fields, thread: Schema.NullOr(Schema.String) })),
})
const Folders = Schema.Array(Schema.Struct({ thread: Schema.String, path: Schema.String }))

const threadIdLength = 36

/** A folder as its segments, or none when it is not written out from the root: such a one could stand for any other. */
const segmentsOf = (folder: string) => {
  const segments = folder.split('/').filter(segment => segment !== '')
  return folder.startsWith('/') && !segments.some(segment => segment === '.' || segment === '..') ? segments : undefined
}
/** Two spellings of one folder are one on a disk that ignores case, so a workspace is recognised in either. */
const holds = (outer: string, inner: ReadonlyArray<string>) => {
  const segments = segmentsOf(outer)
  return segments !== undefined && segments.length > 0 && segments.every((segment, at) => segment.toLowerCase() === inner[at]?.toLowerCase())
}

/**
 * Starting, stopping or moving work in a thread needs the right to do so there, also when the call leaves out its own
 * thread, or names a goal, a plan, a question, a landing or a folder instead. What acts in no thread is decided by the
 * role in its project, or is an admin's. Selected by id: members depends on none of these plugins.
 */
export const makeThreadWork = (options: ThreadGuardsOptions): ReadonlyArray<EachContribution> => {
  const { administers, factsOf } = options
  const { judge, worst, guarded, asked, lookedUp, known } = makeThreadGuards(options)
  const only = (who: Who, otherwise: Verdict) => (administers(who) ? Verdict.allow : otherwise)

  /** By the role in the project, as a new thread there is. */
  const byRole = (who: Who, needs: Needs, project: string | undefined) => {
    const decision = options.decide({ ...who, ...needs, thread: undefined, project: project ?? who.invocation.scope.project ?? null })
    return decision.allowed ? Verdict.allow : Verdict.deny(decision.reason)
  }
  /** The thread the call names, else the calling one, as the operation itself takes it; without either, the project's role. */
  const own = (operation: string, right: Right) =>
    guarded(operation, Threaded, ({ thread, threadId, project, repository }, who) => {
      const named = thread ?? threadId ?? who.invocation.scope.thread
      return named === undefined ? Effect.succeed(byRole(who, { operation, right }, project ?? repository)) : judge(who, named, { operation, right })
    })

  /** What an id stands for belongs to a thread; an id nobody knows is the operation's to answer. */
  const found = <A>(
    operation: string,
    right: Right,
    {
      row,
      answer,
      threadOf,
      noun,
      list,
      decides = false,
    }: {
      readonly row: string
      readonly answer: Schema.Codec<A, unknown>
      readonly threadOf: (answer: A) => string | null | undefined
      readonly noun: string
      readonly list: string
      /** The read refuses whoever may not read the thread, a lookup of the guard's own too: it is asked as the caller. */
      readonly decides?: boolean
    },
  ) =>
    guarded(operation, Owned, ({ id, threadId }, who) => {
      const needs = { operation, right }
      const named = threadId ?? (id === undefined ? who.invocation.scope.thread : undefined)
      const inThread = named === undefined ? (id === undefined ? Effect.succeed(only(who, namesNone)) : undefined) : judge(who, named, needs)
      if (id === undefined) return inThread ?? Effect.succeed(Verdict.allow)

      const byId = Effect.gen(function* () {
        const hidden = Verdict.deny(`there is no ${noun} ${id} you may change; \`${list}\` shows the ones you read`)
        const looked = yield* Effect.result(known((decides ? asked : lookedUp)(row, { id }, answer)))
        if (Result.isFailure(looked)) return decides ? hidden : unread
        const thread = Option.isSome(looked.success) ? threadOf(looked.success.value) : undefined
        if (thread === undefined) return Verdict.allow

        return thread === null ? only(who, hidden) : yield* judge(who, thread, needs, hidden)
      })
      return worst(inThread === undefined ? [byId] : [inThread, byId])
    })
  const goals = { row: 'goals.get', answer: GoalRow, threadOf: ({ goal }: typeof GoalRow.Type) => goal?.threadId, noun: 'goal', list: 'notre goals list' }
  const plans = { row: 'plans.get', answer: PlanRow, threadOf: ({ plan }: typeof PlanRow.Type) => plan?.plan.threadId, noun: 'plan', list: 'notre plans list' }
  const questions = {
    row: 'questions.get',
    answer: OfThread,
    threadOf: ({ threadId }: typeof OfThread.Type) => threadId,
    noun: 'question',
    list: 'notre questions list',
    decides: true,
  }
  const stewards = {
    row: 'prSteward.status',
    answer: StewardRow,
    threadOf: ({ config }: typeof StewardRow.Type) => config.threadId,
    noun: 'pull request steward',
    list: 'notre prSteward list',
  }

  /** A line of the landing queue is its thread's; one a person queued, or that names no known thread, is an admin's. */
  const onLine = (operation: string) =>
    guarded(operation, Line, ({ queue, bookmark }, who) =>
      Effect.gen(function* () {
        const { entries, open } = yield* lookedUp('landing.queue', queue === undefined ? {} : { queue }, Queue)
        const calling = who.invocation.scope.thread
        const threadOf = ({ by, thread }: { readonly by: string | null; readonly thread?: string | null }) => {
          if (typeof thread === 'string') return thread
          const id = by?.startsWith('thread-') === true ? by.slice('thread-'.length) : ''
          if (id.length === threadIdLength) return id
          // A short name counts only for the thread that carries it: nobody else is looked for behind it.
          return id.length >= 8 && calling?.startsWith(id) === true ? calling : null
        }
        const threads = [...entries, ...open].filter(line => line.bookmark === bookmark).map(threadOf)
        const named = threads.flatMap(thread => (thread === null ? [] : [thread]))
        const all = named.length > 0 && named.length === threads.length

        return all
          ? yield* worst([...new Set(named)].map(thread => judge(who, thread, { operation, right: 'approve' }, beyondThread)))
          : only(who, beyondThread)
      }),
    )

  /** The folder wins over the thread, as in the operation: it is the workspace's thread, or the named thread's own project. */
  const inRepository = (operation: string, right: Right) =>
    guarded(operation, Repository, ({ root, thread }, who) =>
      Effect.gen(function* () {
        const needs = { operation, right }
        const named = thread ?? who.invocation.scope.thread
        if (root === undefined) return named === undefined ? only(who, namesNone) : yield* judge(who, named, needs)
        const folder = segmentsOf(root.trim())
        if (folder === undefined) return only(who, beyondThread)
        const workspaces = yield* lookedUp('workspaces.list', {}, Folders)
        const inside = workspaces.filter(({ path }) => holds(path, folder)).toSorted((one, other) => other.path.length - one.path.length)[0]
        if (inside !== undefined) return yield* judge(who, inside.thread, needs, beyondThread)
        const project = named === undefined ? undefined : (yield* factsOf(named))?.project

        return named !== undefined && typeof project === 'string' && holds(project, folder) ? yield* judge(who, named, needs) : only(who, beyondThread)
      }),
    )

  const asSteerer: Needs = { operation: 'agent.steer', right: 'steer' }
  /** Who gets the notices: the calling thread, else the one the call names. */
  const subscribing = (operation: string) =>
    guarded(operation, Subscribed, ({ subscriberThreadId }, who) => {
      const subscriber = who.invocation.scope.thread ?? subscriberThreadId
      return subscriber === undefined ? Effect.succeed(Verdict.allow) : judge(who, subscriber, asSteerer)
    })

  return [
    ...['questions.ask', 'projectScripts.run', 'bestof.start', 'swarm.start', 'goals.create', 'plans.start', 'threads.mute'].map(id => own(id, 'steer')),
    ...['artifacts.deliver', 'whiteboard.create'].map(id => own(id, 'queue')),
    own('envelopes.create', 'approve'),
    // A file stored for no thread is nobody's but its reader's: a page, an upload before its message.
    guarded('artifacts.put', Threaded, ({ thread }, who) => {
      const named = thread ?? who.invocation.scope.thread
      return named === undefined ? Effect.succeed(Verdict.allow) : judge(who, named, { operation: 'artifacts.put', right: 'queue' })
    }),
    ...['block', 'complete', 'extend', 'pause', 'resume', 'update'].map(verb => found(`goals.${verb}`, 'steer', goals)),
    ...['cancel', 'extend', 'pause', 'resume'].map(verb => found(`plans.${verb}`, 'steer', plans)),
    ...['approve', 'reject'].map(verb => found(`plans.${verb}`, 'approve', plans)),
    ...['escalate', 'link', 'unlink'].map(verb => found(`questions.${verb}`, 'steer', questions)),
    ...['check', 'stop'].map(verb => found(`prSteward.${verb}`, 'steer', stewards)),
    found('prSteward.merge', 'approve', stewards),
    ...['threads.subscribe', 'threads.unsubscribe'].map(subscribing),
    guarded('delegation.resolve', Child, ({ childThreadId }, who) => judge(who, childThreadId, { operation: 'delegation.resolve', right: 'steer' })),
    guarded('models.route.set', Routed, ({ target }, who) =>
      target._tag === 'Thread' && target.thread !== undefined
        ? judge(who, target.thread, { operation: 'models.route.set', right: 'steer' })
        : Effect.succeed(only(who, beyondThread)),
    ),
    // The thread itself by `defaultOperationRights`; the project it goes to as a new thread there would be.
    guarded('threads.setProject', Moved, ({ project }, who) => Effect.succeed(byRole(who, { operation: 'threads.create', right: 'queue' }, project))),
    guarded('threads.purge', Purged, ({ threads, forks = [] }, who) =>
      worst([...threads, ...forks].map(thread => judge(who, thread, { operation: 'threads.purge', right: 'manage' }))),
    ),
    guarded('runs.prune', Pruned, ({ runIds = [] }, who) =>
      runIds.length === 0
        ? Effect.succeed(only(who, beyondThread))
        : worst(
            runIds.map(run =>
              Effect.flatMap(options.threadOfRun(run), thread => {
                if (thread === undefined) return Effect.succeed(Verdict.allow)
                return thread === null ? Effect.succeed(only(who, beyondThread)) : judge(who, thread, { operation: 'runs.prune', right: 'manage' })
              }),
            ),
          ),
    ),
    ...['landing.drop', 'landing.requeue'].map(onLine),
    ...['chatBridge.pause', 'chatBridge.resume'].map(operation =>
      guarded(operation, Mirrors, ({ thread, channel }, who) =>
        thread === undefined || channel !== undefined
          ? Effect.succeed(only(who, beyondThread))
          : judge(who, thread, { operation, right: 'manage' }, hiddenThread(thread)),
      ),
    ),
    ...['abandon', 'bookmark.set', 'describe', 'duplicate', 'edit', 'fetch', 'new', 'rebase', 'revert', 'tag.set', 'undo'].map(verb =>
      inRepository(`vcs.${verb}`, 'steer'),
    ),
    inRepository('vcs.push', 'approve'),
    ...['landing.reorder', 'leftovers.abandon', 'leftovers.land', 'leftovers.remove', 'leftovers.rescue'].map(operation =>
      guarded(operation, Schema.Unknown, (_input, who) => Effect.succeed(only(who, beyondThread))),
    ),
  ]
}
