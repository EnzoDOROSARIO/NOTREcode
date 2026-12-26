import { contributeEach, type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Array, Effect, Option, Ref, Schema, Stream } from 'effect'
import { narrowed, rest, type ThreadReadsOptions } from './thread-rows.ts'
import { WatchedCommands } from './watched-commands.ts'

export const TriggerRow = Schema.StructWithRest(Schema.Struct({ source: Schema.Json, action: Schema.Json }), rest)
export type TriggerRow = typeof TriggerRow.Type
const FireRow = Schema.StructWithRest(Schema.Struct({ triggerId: Schema.String, event: Schema.Json, result: Schema.Json }), rest)
export type FireRow = typeof FireRow.Type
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

/**
 * A trigger carries words of the threads it names: the message it wakes one with, what it watches, what a fire saw. So
 * reading it, its fires or their number follows the right to read every one of them, as `threads.list` decides. A run
 * it names stands for the run's thread, and one that is not known leaves it to an owner. A trigger that names no thread
 * belongs to the installation, which a guest is no part of. The command it runs is a tool call's argument, and what the
 * command printed is that call's result: both are shown to who may approve in every thread it names, or to an admin when
 * it names none. Operations are selected by id: members does not depend on the triggers plugin.
 */
export const makeTriggerReads = (options: ThreadReadsOptions): ReadonlyArray<EachContribution> => {
  /** Each row with the threads it names; `undefined` when they are not known. */
  const placed = <Row>(rows: ReadonlyArray<Row>, namedBy: (row: Row) => ReadonlyArray<Name> | undefined) =>
    Effect.gen(function* () {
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

      return named.map(({ row, names }) => ({ row, threads: names === undefined ? undefined : threadsOf(names) }))
    })
  /** The rows whose threads the caller reads, all of them; one whose threads are not known is left out. */
  const readable = <Row>(rows: ReadonlyArray<Row>, namedBy: (row: Row) => ReadonlyArray<Name> | undefined) =>
    Effect.gen(function* () {
      const guest = options.isGuest(yield* CurrentInvocation)
      const each = yield* placed(rows, namedBy)
      const known = yield* options.readableIds([...new Set(each.flatMap(({ threads = [] }) => threads))])

      return each.flatMap(({ row, threads }) => {
        if (threads === undefined || (guest && threads.length === 0)) return []
        return threads.every(thread => known.has(thread)) ? [row] : []
      })
    })
  const namedByTrigger = ({ source, action }: TriggerRow) => [...namesIn(source), ...namesIn(action)]
  const readableTriggers = (rows: ReadonlyArray<TriggerRow>) => readable(rows, namedByTrigger)
  /** The rows, without the command in those that hold one, unless the caller may approve in every thread the row names. */
  const withCommands = <Row>(
    rows: ReadonlyArray<Row>,
    {
      namedBy,
      hasOne,
      hide,
    }: { readonly namedBy: (row: Row) => ReadonlyArray<Name> | undefined; readonly hasOne: (row: Row) => boolean; readonly hide: (row: Row) => Row },
  ) =>
    Effect.gen(function* () {
      const held = yield* placed(rows.filter(hasOne), namedBy)
      if (held.length === 0) return rows
      const threads = [...new Set(held.flatMap(({ threads: named = [] }) => named))]
      const approved = new Set(yield* Effect.filter(threads, options.approvesIn, { concurrency: 8 }))
      const administers = yield* options.administers
      const whole = new Set(
        held.flatMap(({ row, threads: named }) => {
          if (named === undefined) return []
          return (named.length === 0 ? administers : named.every(thread => approved.has(thread))) ? [row] : []
        }),
      )

      return rows.map(row => (hasOne(row) && !whole.has(row) ? hide(row) : row))
    })
  const shownTriggers = (rows: ReadonlyArray<TriggerRow>) =>
    withCommands(rows, { namedBy: namedByTrigger, hasOne: WatchedCommands.inTrigger, hide: WatchedCommands.hideInTrigger })
  const shownTrigger = (row: TriggerRow) => Effect.map(shownTriggers([row]), ([shown = WatchedCommands.hideInTrigger(row)]) => shown)

  const shownFires = (rows: ReadonlyArray<FireRow>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      // A fire whose trigger is gone names nothing to decide on, so only an owner still reads it.
      const found = yield* Effect.forEach(
        new Set(rows.map(row => row.triggerId)),
        id =>
          kernel.invokeEncoded('triggers.get', { id }).pipe(
            options.asLookup,
            Effect.flatMap(decodeTrigger),
            Effect.map(trigger => [id, trigger] as const),
            Effect.option,
          ),
        { concurrency: 8 },
      )
      const triggers = new Map(Array.getSomes(found))

      const namedBy = ({ triggerId, event, result }: FireRow) => {
        const trigger = triggers.get(triggerId)
        return trigger === undefined ? undefined : [...namedByTrigger(trigger), ...namesIn(event), ...namesIn(result)]
      }

      return yield* withCommands(yield* readable(rows, namedBy), {
        namedBy,
        hasOne: fire => WatchedCommands.inFire(fire, triggers.get(fire.triggerId)),
        hide: fire => WatchedCommands.hideInFire(fire, triggers.get(fire.triggerId)),
      })
    })

  return [
    narrowed(options, 'triggers.list', Schema.Unknown, Schema.Array(TriggerRow), rows => Effect.flatMap(readableTriggers(rows), shownTriggers)),
    narrowed(options, 'triggers.history', Schema.Unknown, Schema.Array(FireRow), shownFires),
    // A change answers with the trigger, to who may steer there.
    ...['triggers.get', 'triggers.update', 'triggers.enable', 'triggers.disable', 'triggers.remove'].map(operation =>
      narrowed(options, operation, Schema.Unknown, TriggerRow, shownTrigger),
    ),
    narrowed(options, 'triggers.fire', Schema.Unknown, FireRow, fire =>
      Effect.map(shownFires([fire]), ([shown = WatchedCommands.hideInFire(fire, undefined)]) => shown),
    ),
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
