import { contributeEach, type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { redactedArguments } from '@notrecode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import type { Right } from './contracts.ts'
import { makeThreadGuards, type ThreadGuardsOptions } from './thread-guards.ts'
import { narrowed, rest, type ThreadReadsOptions } from './thread-rows.ts'

const OfThread = Schema.NullOr(Schema.String)
const Named = Schema.Struct({ name: Schema.String })
const Holders = Schema.Array(Schema.Struct({ name: Schema.String, thread: OfThread }))
const Process = Schema.StructWithRest(
  Schema.Struct({
    thread: OfThread,
    command: Schema.String,
    cwd: Schema.String,
    env: Schema.Record(Schema.String, Schema.String),
    log: Schema.String,
  }),
  rest,
)
type Process = typeof Process.Type
const HostRow = Schema.StructWithRest(
  Schema.Struct({ command: Schema.String, owner: Schema.NullOr(Schema.StructWithRest(Schema.Struct({ thread: OfThread }), rest)) }),
  rest,
)
type HostRow = typeof HostRow.Type
const Limits = Schema.Struct({
  limits: Schema.Array(Schema.StructWithRest(Schema.Struct({ surplus: Schema.Array(HostRow), leftAlone: Schema.Array(HostRow) }), rest)),
})
const Disk = Schema.NullOr(Schema.StructWithRest(Schema.Struct({ path: Schema.String }), rest))
const Status = Schema.StructWithRest(Schema.Struct({ disk: Disk }), rest)
const Metrics = Schema.StructWithRest(
  Schema.Struct({
    disk: Disk,
    notrecode: Schema.Array(
      Schema.StructWithRest(
        Schema.Struct({ owner: Schema.StructWithRest(Schema.Struct({ kind: Schema.String, label: Schema.String, thread: OfThread }), rest) }),
        rest,
      ),
    ),
    threads: Schema.Array(Schema.StructWithRest(Schema.Struct({ thread: Schema.String }), rest)),
  }),
  rest,
)

const onlyAdmins = Verdict.deny('this ends every process of the machine, so only an owner or admin of the organization does it')
const veiled = (row: Process) => ({ ...row, command: redactedArguments, cwd: '', env: {}, log: '' })
const atHome = (disk: typeof Disk.Type) => (disk === null ? null : { ...disk, path: '~' })

/**
 * A process belongs to the thread that started it: what it prints and what is typed into it needs `approve` there, as the
 * thread's tool calls do, and its run needs `steer`. One of no thread is the machine's. A name nobody uses and one the
 * caller may not know of get one answer. Selected by id: members depends on neither plugin.
 */
export const makeProcessGuards = (options: ThreadGuardsOptions): ReadonlyArray<EachContribution> => {
  const { judge, worst, guarded, lookedUp, asReader } = makeThreadGuards(options)
  const onProcess = (operation: string, right: Right) =>
    guarded(operation, Named, ({ name }, who) =>
      Effect.gen(function* () {
        const hidden = Verdict.deny(`there is no process ${name} you may reach; \`notre processes list\` shows the ones you read`)
        const rows = yield* lookedUp('processes.list', {}, Holders)
        const thread = rows.find(row => row.name === name)?.thread ?? null
        if (thread === null) return options.administers(who) ? Verdict.allow : hidden

        return yield* worst([judge(who, thread, asReader, hidden), judge(who, thread, { operation, right }, hidden)])
      }),
    )

  return [
    ...['processes.logs', 'processes.follow', 'processes.input', 'processes.resize'].map(id => onProcess(id, 'approve')),
    ...['processes.stop', 'processes.restart'].map(id => onProcess(id, 'steer')),
    guarded('processes.shutdown', Schema.Unknown, (_input, who) => Effect.succeed(options.administers(who) ? Verdict.allow : onlyAdmins)),
  ]
}

/**
 * What the processes and the machine say of a thread's work, narrowed to the threads the caller reads. What a process
 * runs, where, with which values and where its output goes is shown to whoever may approve in its thread. The machine's
 * numbers are everybody's; the folder it measures is not.
 */
export const makeProcessReads = (options: ThreadReadsOptions): ReadonlyArray<EachContribution> => {
  /** How much of a row the caller sees, by the thread that started it. */
  const sightOf = (of: ReadonlyArray<string | null>) =>
    Effect.gen(function* () {
      const known = yield* options.readableIds([...new Set(of.flatMap(thread => thread ?? []))])
      const whole = new Set(yield* Effect.filter([...known], options.approvesIn))
      const administers = yield* options.administers

      return <Row>(row: Row, thread: string | null, veil: (row: Row) => Row): ReadonlyArray<Row> => {
        if (thread === null) return administers ? [row] : []
        if (!known.has(thread)) return []
        return [whole.has(thread) ? row : veil(row)]
      }
    })
  const threadOf = ({ owner }: HostRow) => owner?.thread ?? null
  const hideCommand = (row: HostRow) => ({ ...row, command: redactedArguments })

  return [
    narrowed(options, 'processes.list', Schema.Unknown, Schema.Array(Process), rows =>
      Effect.map(sightOf(rows.map(({ thread }) => thread)), shown => rows.flatMap(row => shown(row, row.thread, veiled))),
    ),
    // They answer with the process as it is now.
    ...['processes.start', 'processes.stop', 'processes.restart'].map(id =>
      narrowed(
        options,
        id,
        Schema.Unknown,
        Process,
        row => Effect.map(row.thread === null ? options.administers : options.approvesIn(row.thread), whole => (whole ? row : veiled(row))),
        asked => asked,
        'words',
      ),
    ),
    narrowed(options, 'host.limits', Schema.Unknown, Limits, ({ limits }) =>
      Effect.map(sightOf(limits.flatMap(({ surplus, leftAlone }) => [...surplus, ...leftAlone].map(threadOf))), shown => {
        const cut = (rows: ReadonlyArray<HostRow>) => rows.flatMap(row => shown(row, threadOf(row), hideCommand))

        return { limits: limits.map(limit => ({ ...limit, surplus: cut(limit.surplus), leftAlone: cut(limit.leftAlone) })) }
      }),
    ),
    narrowed(options, 'host.metrics', Schema.Unknown, Metrics, answer =>
      Effect.gen(function* () {
        if (yield* options.administers) return answer
        const { disk, notrecode, threads } = answer
        const known = yield* options.readableIds([
          ...new Set([...threads.map(({ thread }) => thread), ...notrecode.flatMap(({ owner }) => owner.thread ?? [])]),
        ])

        return {
          ...answer,
          disk: atHome(disk),
          notrecode: notrecode.flatMap(row => {
            if (row.owner.thread === null) return [{ ...row, owner: { ...row.owner, label: row.owner.kind } }]
            return known.has(row.owner.thread) ? [row] : []
          }),
          threads: threads.filter(({ thread }) => known.has(thread)),
        }
      }),
    ),
    contributeEach({
      select: ({ id }) => id === 'host.status',
      build: () => ({
        phase: 'around',
        name: 'words-host.status',
        band: 'policy',
        wrap: next => input =>
          Stream.unwrap(
            Effect.gen(function* () {
              const opened = next(input)
              const inner = Stream.isStream(opened) ? opened : Stream.fromEffect(opened)
              if ((yield* options.readsAll(yield* CurrentInvocation)) || (yield* options.administers)) return inner

              return Stream.mapEffect(inner, reading =>
                Schema.decodeUnknownEffect(Status)(reading).pipe(
                  Effect.orDie,
                  Effect.map(status => ({ ...status, disk: atHome(status.disk) })),
                ),
              )
            }),
          ),
      }),
    }),
  ]
}
