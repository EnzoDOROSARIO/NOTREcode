import { contributeEach, type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Array, Effect, Option, Ref, Schema, Stream } from 'effect'

/** What the members guards already know how to answer (`makeAccess`): this file decides nothing on its own. */
export interface ThreadReadsOptions {
  /** Whether nothing is narrowed for this caller: an owner, no organization, or a server job that acts for nobody. */
  readonly readsAll: (invocation: Invocation) => Effect.Effect<boolean, never, Kernel>
  readonly isGuest: (invocation: Invocation) => boolean
  /** Of these threads, the ones the caller reads: the rule behind `threads.list`. */
  readonly readableIds: (threads: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>, never, Kernel>
  /** The thread a run belongs to: `null` when it has none, `undefined` when there is no such run. */
  readonly threadOfRun: (run: string) => Effect.Effect<string | null | undefined, unknown, Kernel>
  /** One element each time a right is given or taken. */
  readonly rightsChanged: Stream.Stream<void>
  readonly asLookup: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

/** Keeps the fields a check does not read, so a filtered answer is the answer it was given. */
const rest = [Schema.Record(Schema.String, Schema.Unknown)] as const
export const TriggerRow = Schema.StructWithRest(Schema.Struct({ source: Schema.Json, action: Schema.Json }), rest)
export type TriggerRow = typeof TriggerRow.Type
const FireRow = Schema.StructWithRest(Schema.Struct({ triggerId: Schema.String, event: Schema.Json, result: Schema.Json }), rest)
type FireRow = typeof FireRow.Type
const Named = Schema.Struct({ id: Schema.String })
const Count = Schema.Struct({ count: Schema.Number })

const decodeTrigger = Schema.decodeUnknownEffect(TriggerRow)
const decodeTriggers = Schema.decodeUnknownEffect(Schema.Array(TriggerRow))
const decodeNamed = Schema.decodeUnknownOption(Named)
const decodeCount = Schema.decodeUnknownOption(Count)
const decodeInput = Schema.decodeUnknownEffect(Schema.Json)

const threadField = /threads?(?:ids?)?$/iu
const threadAddress = /^thread:(.+)$/u
const runField = /runids?$/iu
const runAddress = /^run:([^\s:]+)(?::\S*)?$/u
/** Filled in when the trigger fires, from what its source saw. */
const template = /\{\{.*\}\}/u

const isList = (value: Schema.Json): value is ReadonlyArray<Schema.Json> => Array.isArray(value)

export interface Name {
  readonly kind: 'thread' | 'run'
  readonly id: string
}
const kindOfField = (field: string): Name['kind'] | undefined => {
  if (threadField.test(field)) return 'thread'
  return runField.test(field) ? 'run' : undefined
}
/** Every thread and run a trigger or a fire names: in a field that holds one, or as an address (`thread:<id>`, `run:<id>`). */
const namesIn = (value: Schema.Json, field?: Name['kind']): ReadonlyArray<Name> => {
  if (typeof value === 'string') {
    const thread = threadAddress.exec(value)?.[1]
    if (thread !== undefined) return [{ kind: 'thread', id: thread }]
    const run = runAddress.exec(value)?.[1]
    if (run !== undefined) return [{ kind: 'run', id: run }]
    return field !== undefined && value !== '' ? [{ kind: field, id: value }] : []
  }
  if (value === null || typeof value !== 'object') return []
  if (isList(value)) return value.flatMap(each => namesIn(each, field))

  return Object.entries(value).flatMap(([name, each]) => namesIn(each, kindOfField(name)))
}

/** What a trigger says of itself, for the other checks on it. */
export class TriggerNames {
  static readonly namedIn = (value: Schema.Json) => namesIn(value)
  /** Whether the name is filled in only when the trigger fires. */
  static readonly isTemplate = ({ id }: Name) => template.test(id)
}

/** Filters an answer for whoever a check applies to; one that cannot be read back ends the call rather than leave whole. */
export const filterRows = <Row>(
  options: Pick<ThreadReadsOptions, 'readsAll'>,
  id: string,
  row: Schema.Codec<Row, unknown>,
  map: (rows: ReadonlyArray<Row>) => Effect.Effect<ReadonlyArray<Row>, never, Kernel>,
): EachContribution => {
  const decode = Schema.decodeUnknownEffect(Schema.Array(row))
  return contributeEach({
    select: operation => operation.id === id,
    build: () => ({
      phase: 'finalize',
      name: `filter-${id}`,
      band: 'policy',
      map: answer =>
        Effect.gen(function* () {
          if (yield* options.readsAll(yield* CurrentInvocation)) return answer

          return yield* map(yield* decode(answer))
        }).pipe(Effect.orDie),
    }),
  })
}

/**
 * A trigger carries words of the threads it names: the message it wakes one with, what it watches, what a fire saw. So
 * reading it, its fires or their number follows the right to read every one of them, as `threads.list` decides. A run
 * it names stands for the run's thread, and one that is not known leaves it to an owner. A trigger that names no thread
 * belongs to the installation, which a guest is no part of. Operations are selected by id: members
 * does not depend on the triggers plugin.
 */
export const makeTriggerReads = (options: ThreadReadsOptions): ReadonlyArray<EachContribution> => {
  /** The rows whose threads the caller reads, all of them; one whose threads are not known is left out. */
  const readable = <Row>(rows: ReadonlyArray<Row>, namedBy: (row: Row) => ReadonlyArray<Name> | undefined) =>
    Effect.gen(function* () {
      const guest = options.isGuest(yield* CurrentInvocation)
      const named = rows.map(row => ({ row, names: namedBy(row) }))
      const runs = new Set(named.flatMap(({ names = [] }) => names.flatMap(({ kind, id }) => (kind === 'run' && !template.test(id) ? [id] : []))))
      const found = yield* Effect.forEach(
        runs,
        run => Effect.map(Effect.option(options.threadOfRun(run)), thread => [run, Option.getOrUndefined(thread)] as const),
        {
          concurrency: 8,
        },
      )
      const threadOf = new Map(found)
      /** Its threads, a run standing for its own; `undefined` when a run is not known. */
      const threadsOf = (names: ReadonlyArray<Name>) => {
        // A run the source fills in is one of those the trigger names elsewhere; alone it could be any.
        const fixed = names.filter(({ kind, id }) => kind === 'thread' || !template.test(id))
        if (fixed.length === 0 && names.length > 0) return undefined
        const threads = fixed.map(({ kind, id }) => (kind === 'thread' ? id : threadOf.get(id)))
        return threads.includes(undefined) ? undefined : threads.filter(thread => typeof thread === 'string')
      }
      const each = named.map(({ row, names }) => ({ row, threads: names === undefined ? undefined : threadsOf(names) }))
      const known = yield* options.readableIds([...new Set(each.flatMap(({ threads = [] }) => threads))])

      return each.flatMap(({ row, threads }) => {
        if (threads === undefined || (guest && threads.length === 0)) return []
        return threads.every(thread => known.has(thread)) ? [row] : []
      })
    })
  const namedByTrigger = ({ source, action }: TriggerRow) => [...namesIn(source), ...namesIn(action)]
  const readableTriggers = (rows: ReadonlyArray<TriggerRow>) => readable(rows, namedByTrigger)

  const readableFires = (rows: ReadonlyArray<FireRow>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      // A fire whose trigger is gone names nothing to decide on, so only an owner still reads it.
      const found = yield* Effect.forEach(
        new Set(rows.map(row => row.triggerId)),
        id =>
          kernel.invokeEncoded('triggers.get', { id }).pipe(
            options.asLookup,
            Effect.flatMap(decodeTrigger),
            Effect.map(trigger => [id, namedByTrigger(trigger)] as const),
            Effect.option,
          ),
        { concurrency: 8 },
      )
      const triggers = new Map(Array.getSomes(found))

      return yield* readable(rows, ({ triggerId, event, result }) => {
        const names = triggers.get(triggerId)
        return names === undefined ? undefined : [...names, ...namesIn(event), ...namesIn(result)]
      })
    })

  return [
    filterRows(options, 'triggers.list', TriggerRow, readableTriggers),
    filterRows(options, 'triggers.history', FireRow, readableFires),
    contributeEach({
      select: operation => operation.id === 'triggers.get',
      build: () => ({
        phase: 'admit',
        name: 'admit-triggers.get',
        guard: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const id = Option.getOrUndefined(decodeNamed(input))?.id
            if (id === undefined || (yield* options.readsAll(invocation))) return Verdict.allow
            const kernel = yield* Kernel
            const found = yield* kernel.invokeEncoded('triggers.get', { id }).pipe(options.asLookup, Effect.flatMap(decodeTrigger), Effect.option)
            // An id nobody knows goes on to the operation, which says so itself.
            if (Option.isNone(found) || (yield* readableTriggers([found.value])).length > 0) return Verdict.allow

            return Verdict.deny(`there is no trigger ${id} you may read; \`notre triggers list\` shows the ones you do`)
          }),
      }),
    }),
    // The number follows the list: it is said again when a trigger the caller reads changes, or a right does.
    contributeEach({
      select: operation => operation.id === 'triggers.watch',
      build: () => ({
        phase: 'around',
        name: 'filter-triggers.watch',
        band: 'policy',
        wrap: next => input =>
          Stream.unwrap(
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const invocation = yield* CurrentInvocation
              const opened = next(input)
              const inner = Stream.isStream(opened) ? opened : Stream.fromEffect(opened)
              const said = yield* Ref.make<string | undefined>(undefined)
              const asked = yield* decodeInput(input).pipe(Effect.orDie)
              const list = kernel.invokeEncoded('triggers.list', asked).pipe(
                Effect.flatMap(decodeTriggers),
                Effect.orElseSucceed(() => []),
              )
              const narrowed = Effect.gen(function* () {
                const rows = yield* list
                // When it next fires is told in words that change with the clock, so they say nothing about a change.
                const state = JSON.stringify(rows, (field: string, value: Schema.Json) => (field === 'nextText' ? undefined : value))
                const before = yield* Ref.getAndSet(said, state)

                return before === state ? [] : [{ count: rows.length }]
              })

              return Stream.merge(
                Stream.map(inner, change => Option.some(change)),
                Stream.map(options.rightsChanged, () => Option.none()),
                { haltStrategy: 'left' },
              ).pipe(
                Stream.mapEffect(change =>
                  Effect.gen(function* () {
                    if (yield* options.readsAll(invocation)) return Option.toArray(Option.flatMap(change, decodeCount))

                    return yield* narrowed
                  }).pipe(withInvocation(invocation)),
                ),
                Stream.flatMap(Stream.fromIterable),
              )
            }),
          ),
      }),
    }),
  ]
}
