import { inboxCounts } from '@maocode/inbox/contracts'
import { modelsRecommend } from '@maocode/models/contracts'
import { runtimeInfo } from '@maocode/runtime'
import { Clock, Config, Effect, Option, Schema } from 'effect'
import type { Caller } from '../caller.ts'
import { withCaller } from '../caller.ts'
import { contextVariables } from '../context-env.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** The `MAO_*` variables a turn exported into this shell, so `mao status` inside an agent's command says where it is. */
const contextFromEnvironment = Effect.forEach(contextVariables, name =>
  Config.option(Config.String(name)).pipe(
    Effect.map(value => [name, Option.getOrUndefined(value)] as const),
    Effect.orElseSucceed(() => [name, undefined] as const),
  ),
)

/**
 * What `plugins.load` actually switches off. The setting names the plugin *files*; the builtins are loaded whatever it
 * says, so a bare `off` next to forty builtin ids read as "plugins are disabled" and contradicted itself.
 */
const loadLine = (load: string) =>
  load === 'off'
    ? 'off: no plugin file loads, the builtins below do'
    : load === 'once'
      ? 'once: plugin files load at boot'
      : 'watch: plugin files reload as you edit them'

/** The model a turn would use: the id, and the next step when nothing answers yet. */
const modelLine = (model: { readonly recommended: string; readonly usable: boolean } | null) => {
  if (model === null) return null
  if (model.usable) return model.recommended
  return `${model.recommended} (nothing answers yet: mao setup)`
}

/**
 * The states where a run still occupies this machine: working, queued, or waiting on a person (`waitingApproval`,
 * `paused`) or on an event (`waiting`). The finished ones are history, not work.
 */
const occupiedRunStates = ['queued', 'running', 'waiting', 'waitingApproval', 'paused'] as const

/** A run as the section reads it (`runs.list`): the thread it belongs to, what it does, and when it last moved. */
const RunRow = Schema.Struct({
  runId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  kind: Schema.String,
  state: Schema.String,
  updatedAt: Schema.Number,
})
type RunRow = typeof RunRow.Type

/** A managed process as the section reads it (`processes.list`): the supervisor's own table, never the OS one. */
const ProcessRow = Schema.Struct({ name: Schema.String, status: Schema.String, startedAt: Schema.Number })
type ProcessRow = typeof ProcessRow.Type

/** What keeps this machine awake (`keepAwake.status`): the inhibitor it holds, and the work holding it. */
const KeepAwakeRow = Schema.Struct({
  inhibited: Schema.Boolean,
  inhibitor: Schema.String,
  holders: Schema.Array(Schema.Struct({ label: Schema.String, since: Schema.Number })),
})
type KeepAwakeRow = typeof KeepAwakeRow.Type

/** What the installation no longer needs (`leftovers.list`), counted: the full list is `mao leftovers`. */
const LeftoversRow = Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })
type LeftoversRow = typeof LeftoversRow.Type

/** What runs here, as the block prints it and as `--json` carries it: `null` for a read whose plugin is not served. */
interface RunningHere {
  readonly runs: ReadonlyArray<RunRow> | null
  readonly processes: ReadonlyArray<ProcessRow> | null
  readonly keepAwake: KeepAwakeRow | null
  readonly leftovers: LeftoversRow | null
}

/**
 * One read of the `Running here` block, by operation id: the plugin behind it may be off, and the server `--remote`
 * describes may not serve it at all. A status line is never worth failing the command for, so an unserved or
 * undecodable answer reads as `null` and the block leaves that line out.
 */
const readRunning = <A>(caller: Caller, id: string, input: Schema.Json, schema: Schema.Codec<A, Schema.Json, never, never>): Effect.Effect<A | null> =>
  caller.invokeEncoded(id, input).pipe(
    Effect.flatMap(output => Schema.decodeUnknownEffect(schema)(output)),
    Effect.orElseSucceed(() => null),
  )

/** A duration a person reads at a glance; a clock that went backwards reads as `0 s`, never as a negative age. */
const age = (since: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - since) / 1_000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours} h` : `${Math.round(hours / 24)} d`
}

/**
 * The run state in the words of the person reading it: what it is doing, and whom it waits for. The plugin's own words
 * (`waitingApproval` twice in a row, say) are what `--json` carries.
 */
const stateLine = (state: string) => {
  switch (state) {
    case 'waitingApproval':
      return 'waiting for you'
    case 'paused':
      return 'paused by you'
    case 'waiting':
      return 'waiting on an event'
    case 'queued':
      return 'queued'
    default:
      // `running`, and any state a plugin adds later: its own word beats one this block would have to guess.
      return state
  }
}

/**
 * What needs a person first, so a thread with a parked run and a working one reads as the parked one. A state this
 * block does not know sorts last: it is mentioned, without claiming to know what it needs.
 */
const priority = (state: string) => {
  switch (state) {
    case 'waitingApproval':
      return 0
    case 'paused':
      return 1
    case 'waiting':
      return 2
    case 'running':
      return 3
    case 'queued':
      return 4
    default:
      return 5
  }
}

/**
 * One row per thread: what it is doing now, and how to attach to it. A run that names no thread (an automation, a
 * schedule) gets its own row, and a thread with several runs shows the one that needs a person, with the rest counted.
 */
const runLines = (runs: ReadonlyArray<RunRow>, now: number) => {
  const bySubject = new Map<string, { readonly label: string; readonly hint: string; readonly runs: Array<RunRow> }>()
  for (const run of runs) {
    const short = (run.threadId ?? run.runId).slice(0, 8)
    const key = run.threadId ?? run.runId
    const known = bySubject.get(key)
    if (known === undefined) {
      bySubject.set(key, {
        label: run.threadId === null ? `run ${short}` : `thread ${short}`,
        hint: run.threadId === null ? `mao runs show ${short}` : `mao chat ${short} --follow`,
        runs: [run],
      })
    } else known.runs.push(run)
  }
  return [...bySubject.values()].map(entry => {
    const [first] = [...entry.runs].sort((left, right) => priority(left.state) - priority(right.state))
    const more = entry.runs.length > 1 ? ` (+${entry.runs.length - 1} more)` : ''
    return `  ${entry.label} ${stateLine(first?.state ?? '')}${more} · ${age(first?.updatedAt ?? now, now)} · ${entry.hint}`
  })
}

/**
 * One compact status block: what the runtime booted, where its data is, which plugins are on, which model answers a
 * turn, whether the project is trusted, what waits in the inbox (`null` when the inbox built-in is off) and what runs
 * on this machine. With `--remote` it describes the running server instead (its profile, its boot time, the participant
 * its token runs as); the `MAO_*` variables stay this shell's, because they say where this command ran.
 */
export const runStatus = (target: RemoteTarget) =>
  withCaller(target, { capabilities: [] }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const info = yield* caller.invoke(runtimeInfo, {})
      const { builtin } = info.plugins
      const inboxOn = builtin.includes('inbox')
      const inbox = inboxOn ? yield* caller.invoke(inboxCounts, {}) : null
      // Whatever the model plugin offers, or nothing when it is off: the first thing a new installation has not set up.
      const model = builtin.includes('models')
        ? yield* caller.invoke(modelsRecommend, {}).pipe(
            Effect.map(modelLine),
            Effect.orElseSucceed(() => null),
          )
        : null
      const context = (yield* contextFromEnvironment).filter(([, value]) => value !== undefined)
      // What runs here, by operation id so a plugin this installation leaves off costs one failed call of nothing.
      const [runs, processes, keepAwake, leftovers] = yield* Effect.all(
        [
          readRunning(caller, 'runs.list', { states: occupiedRunStates }, Schema.Array(RunRow)),
          readRunning(caller, 'processes.list', {}, Schema.Array(ProcessRow)),
          readRunning(caller, 'keepAwake.status', {}, KeepAwakeRow),
          readRunning(caller, 'leftovers.list', {}, LeftoversRow),
        ],
        { concurrency: 'unbounded' },
      )
      const now = yield* Clock.currentTimeMillis
      const running: RunningHere = {
        runs,
        processes: processes === null ? null : processes.filter(process => process.status === 'running'),
        // An inhibitor nobody holds, and a ledger with nothing to remove, are the normal case: neither is worth a line.
        keepAwake: keepAwake === null || keepAwake.holders.length === 0 ? null : keepAwake,
        leftovers: leftovers === null || leftovers.items.length === 0 ? null : leftovers,
      }
      yield* render(
        { ...info, inbox, model, running },
        Effect.gen(function* () {
          const boot = info.bootMillis === null ? '' : ` · boot ${info.bootMillis} ms`
          yield* out.line(`maocode ${info.profile}${boot}`)
          yield* out.line(`home    ${info.home}`)
          yield* out.line(`who     ${info.participant.id} (${info.participant.kind})`)
          yield* out.line(`project ${info.project ?? '(none)'}`)
          yield* out.line(`sqlite  ${info.sqlite}`)
          yield* out.line(`plugins ${loadLine(info.plugins.load)}`)
          yield* out.line(`builtins ${builtin.join(', ')}`)
          if (model !== null) yield* out.line(`model   ${model}`)
          yield* out.line(`approvals ${info.approvals}`)
          if (info.trust !== null)
            yield* out.line(`trust   ${info.trust.status} (${info.trust.source})${info.trust.hint === null ? '' : ` · ${info.trust.hint}`}`)
          if (inbox !== null) yield* out.line(`inbox   ${inbox.unread} unread · ${inbox.needsYou} need you${inbox.unread > 0 ? ' · mao inbox' : ''}`)
          if (info.server !== null) yield* out.line(`server  ${info.server.url}`)
          for (const [name, value] of context) yield* out.line(`${name} ${value}`)

          // What this machine is doing right now, each line naming the command that shows more of it.
          const lines = running.runs === null ? [] : runLines(running.runs, now)
          const managed = running.processes ?? []
          yield* out.line('')
          yield* out.line('Running here')
          for (const line of lines) yield* out.line(line)
          for (const process of managed) yield* out.line(`  process ${process.name} ${process.status} · ${age(process.startedAt, now)} · mao ps`)
          if (running.keepAwake !== null) {
            const holders = running.keepAwake.holders.map(holder => holder.label).join(', ')
            const count = running.keepAwake.holders.length
            yield* out.line(`  keep awake ${count} ${count === 1 ? 'holder' : 'holders'}: ${holders} · ${running.keepAwake.inhibitor}`)
          }
          if (running.leftovers !== null) yield* out.line(`  leftovers ${running.leftovers.items.length} · mao leftovers`)
          if (lines.length === 0 && managed.length === 0 && running.keepAwake === null && running.leftovers === null)
            yield* out.line(running.runs === null ? '  unreadable: runs.list is not served here' : '  nothing runs here')
        }),
      )
    }),
  )
