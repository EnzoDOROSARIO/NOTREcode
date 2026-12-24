import { Clock, Effect, Exit, Option, Schema, Stream } from 'effect'
import { describeError } from './errors.ts'
import { makePageChannel } from './shell-channel.ts'

/**
 * What this page knows about draft annotations before the server says it (owner 2026-12-24): one just written is kept
 * here from the press, and one a message is taking with it leaves every view at that press. The annotations plugin
 * draws both (its layer, the composer's chip, its panel); the thread view's send, steer and queue take the drafts.
 *
 * A draft is named by its `key`, made at the press: the server stores it as `<participant>:<key>`, so the copy here and
 * the server's are one draft, and a repeated add cannot make two.
 */

interface LocalDraft {
  readonly key: string
  readonly threadId: string
  readonly text: string
  readonly comment: string
  readonly messageId: string
  /** `saved`: the server answered, and its list has not shown the draft yet. */
  readonly state: 'saving' | 'saved' | 'failed'
  /** Why it was not saved; `''` otherwise. */
  readonly error: string
}

export type NewLocalDraft = Omit<LocalDraft, 'state' | 'error'>

export interface DraftAnnotationsState {
  readonly local: ReadonlyArray<LocalDraft>
  /** Drafts a message is taking, by key: `null` while it is on its way, then when it was delivered (ms). */
  readonly taken: ReadonlyMap<string, number | null>
  /** The server's id of each draft written here, by key. */
  readonly known: ReadonlyMap<string, string>
}

/** A message named an annotation the server does not hold: it stays unsent, so the words never leave without it. */
export class AnnotationNotSaved extends Schema.TaggedError<AnnotationNotSaved>()('AnnotationNotSaved', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const localPrefix = 'local:'

const keyOf = (id: string) => id.slice(id.lastIndexOf(':') + 1)

/** A delivered draft the server still lists this long after was not removed there: it shows again. */
const settleMillis = 5_000

const without = <V>(map: ReadonlyMap<string, V>, keys: ReadonlySet<string>): ReadonlyMap<string, V> => new Map([...map].filter(([key]) => !keys.has(key)))

export class DraftAnnotations {
  private readonly channel = makePageChannel<DraftAnnotationsState>({ local: [], taken: new Map(), known: new Map() }, (left, right) => left === right)

  /** The current state, then every change. */
  get changes(): Stream.Stream<DraftAnnotationsState> {
    return this.channel.changes
  }

  readonly current = () => this.channel.current()

  /** Whether two ids name one draft: its id here and the one the server gave it. */
  static readonly same = (left: string, right: string) => keyOf(left) === keyOf(right)

  static readonly isTaken = (state: DraftAnnotationsState, id: string) => state.taken.has(keyOf(id))

  /** The id a view shows for a draft written here: the server's once known. */
  static readonly idOf = (state: DraftAnnotationsState, draft: LocalDraft) => state.known.get(draft.key) ?? `${localPrefix}${draft.key}`

  private readonly change = (next: (state: DraftAnnotationsState) => DraftAnnotationsState) =>
    Effect.sync(() => this.channel.publish(next(this.channel.current())))

  /** Keeps `draft` on the page at once, then runs `add`, whose failure stays on the draft until a retry or a delete. */
  readonly save = <R>(draft: NewLocalDraft, add: Effect.Effect<{ readonly annotations: ReadonlyArray<{ readonly id: string }> }, unknown, R>) =>
    this.change(state => ({
      ...state,
      local: state.local.some(entry => entry.key === draft.key)
        ? state.local.map(entry => (entry.key === draft.key ? { ...draft, state: 'saving', error: '' } : entry))
        : [...state.local, { ...draft, state: 'saving', error: '' }],
    })).pipe(
      Effect.andThen(add),
      Effect.mapError(describeError),
      Effect.onExit(exit =>
        this.change(state => {
          const settled = Exit.isSuccess(exit)
            ? { state: 'saved' as const, error: '' }
            : { state: 'failed' as const, error: Option.getOrElse(Exit.findErrorOption(exit), () => 'The save stopped before the server answered') }
          const id = Exit.isSuccess(exit) ? exit.value.annotations.find(each => keyOf(each.id) === draft.key)?.id : undefined
          return {
            ...state,
            local: state.local.map(entry => (entry.key === draft.key ? { ...entry, ...settled } : entry)),
            known: id === undefined ? state.known : new Map(state.known).set(draft.key, id),
          }
        }),
      ),
      Effect.ignore,
    )

  /** Forgets drafts of a thread that never reached the server: the one `id` names, or every one that failed. */
  readonly discard = (threadId: string, id?: string) =>
    this.change(state => {
      const kept = state.local.filter(entry => entry.threadId !== threadId || (id === undefined ? entry.state !== 'failed' : entry.key !== keyOf(id)))
      return kept.length === state.local.length ? state : { ...state, local: kept }
    })

  /** The server listed a thread's drafts: what it holds, or answered for and no longer holds, needs no copy here. */
  readonly seen = (threadId: string, ids: ReadonlyArray<string>) =>
    Effect.flatMap(Clock.currentTimeMillis, now =>
      this.change(state => {
        const listed = new Map(ids.map(id => [keyOf(id), id]))
        const covered = state.local.filter(entry => entry.threadId === threadId && (listed.has(entry.key) || entry.state === 'saved'))
        const undelivered = [...state.taken].filter(([key, at]) => at !== null && now - at >= settleMillis && listed.has(key)).map(([key]) => key)
        if (covered.length === 0 && undelivered.length === 0) return state
        const known = new Map(state.known)
        for (const entry of covered) {
          const id = listed.get(entry.key)
          if (id !== undefined) known.set(entry.key, id)
        }
        return { local: state.local.filter(entry => !covered.includes(entry)), taken: without(state.taken, new Set(undelivered)), known }
      }),
    )

  /** Waits until none of the drafts `among` picks is still on its way to the server. */
  private readonly settled = (among: (draft: LocalDraft) => boolean) =>
    this.channel.changes.pipe(
      Stream.filter(state => !state.local.some(entry => entry.state === 'saving' && among(entry))),
      Stream.runHead,
      Effect.map(Option.getOrElse(this.current)),
    )

  /** Before a thread's drafts are all deleted on the server: one still being saved would land after that and stay. */
  readonly forgetUnsaved = (threadId: string) =>
    Effect.andThen(
      this.settled(entry => entry.threadId === threadId),
      this.discard(threadId),
    )

  /** Waits for the saves still in flight among `keys`, or fails with why one of them did not reach the server. */
  private readonly savedIds = (keys: ReadonlyArray<string>, ids: ReadonlyArray<string>) =>
    this.settled(entry => keys.includes(entry.key)).pipe(
      Effect.flatMap(state => {
        const failed = state.local.find(entry => entry.state === 'failed' && keys.includes(entry.key))
        return failed === undefined
          ? Effect.succeed(ids.map(id => state.known.get(keyOf(id)) ?? id))
          : Effect.fail(
              new AnnotationNotSaved({
                message: `An annotation of this message was not saved: ${failed.error}`,
                hint: 'Press Retry on it in the annotations above the message box, or delete it, then send again.',
              }),
            )
      }),
    )

  /**
   * Runs a send that takes the drafts `ids`: they leave every view before anything else happens and come back when it
   * fails, stops, or answers that it `carried` nothing. `send` gets the server's ids, once every save in flight is done.
   */
  readonly carry = <A, E, R>(input: {
    readonly ids: ReadonlyArray<string>
    readonly send: (ids: ReadonlyArray<string>) => Effect.Effect<A, E, R>
    readonly carried: (answer: A) => boolean
  }): Effect.Effect<A, E | AnnotationNotSaved, R> =>
    Effect.suspend(() => {
      const free = input.ids.filter(id => !DraftAnnotations.isTaken(this.current(), id))
      if (free.length === 0) return input.send([])
      const keys = free.map(keyOf)
      const mine = new Set(keys)
      return this.change(state => ({ ...state, taken: new Map([...state.taken, ...keys.map(key => [key, null] as const)]) })).pipe(
        Effect.andThen(this.savedIds(keys, free)),
        Effect.flatMap(input.send),
        Effect.onExit(exit =>
          Effect.flatMap(Clock.currentTimeMillis, now =>
            this.change(state =>
              Exit.isSuccess(exit) && input.carried(exit.value)
                ? {
                    ...state,
                    local: state.local.filter(entry => !mine.has(entry.key)),
                    taken: new Map([...state.taken, ...keys.map(key => [key, now] as const)]),
                  }
                : { ...state, taken: without(state.taken, mine) },
            ),
          ),
        ),
      )
    })
}

/** The page's own: every island and the thread view share it. A test makes another. */
export const draftAnnotations = new DraftAnnotations()
