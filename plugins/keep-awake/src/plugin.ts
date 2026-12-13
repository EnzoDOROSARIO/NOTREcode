import { contribute, contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Context, Effect, Layer, Option, Schema } from 'effect'
import { keepAwakeStatus } from './contracts.ts'
import { type KeepAwakeShape, makeKeepAwake } from './counter.ts'
import { type InhibitorCommands, SleepInhibitor, systemInhibitorLayer } from './inhibitor.ts'
import { keepAwakeChip } from './ui-metadata.ts'

/** One operation whose call means this machine is doing work, and the words the status uses for it. */
interface KeepAwakeWatch {
  readonly operation: string
  readonly label: string
}

/** What makes a machine stay awake: a run driven here, and work fanned out to fleet workers. */
const defaultWatched: ReadonlyArray<KeepAwakeWatch> = [
  // Every durable run this process drives: an agent turn (`agent.turn`), a `notre serve` run resumed after a restart.
  { operation: 'runs.drive', label: 'a run in flight' },
  // A command on a fleet worker, a program streamed on one: the controller waits while the worker runs.
  { operation: 'fleet.run', label: 'a command on a fleet worker' },
  { operation: 'fleet.exec', label: 'a program streamed on a fleet worker' },
  // A test run split across workers, and the shards it waits on.
  { operation: 'tests.run', label: 'a test run across workers' },
]

/**
 * `auto`: hold only while watched work runs, so a one-shot query holds nothing while a run, a fleet command or a test
 * run holds one assertion until it ends. `on` holds from boot (a machine left to serve), `off` never does.
 */
const KeepAwakeMode = Schema.Literals(['auto', 'on', 'off'])
type KeepAwakeMode = typeof KeepAwakeMode.Type

export interface KeepAwakeOptions {
  readonly mode?: KeepAwakeMode | undefined
  readonly keepDisplayAwake?: boolean | undefined
  readonly systemSleepOnAc?: boolean | undefined
  readonly watched?: ReadonlyArray<KeepAwakeWatch> | undefined
}

const SubjectFields = Schema.Struct({
  runId: Schema.optionalKey(Schema.String),
  workerId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
})
const decodeSubject = Schema.decodeUnknownOption(SubjectFields)

/**
 * Observes one operation: its first event retains, its end releases, so what holds the assertion is exactly the work in
 * flight here. It never changes the call, and an operation this generation does not serve is skipped.
 */
const observe = (options: { readonly watch: KeepAwakeWatch; readonly keepAwake: KeepAwakeShape }): EachContribution =>
  contributeEach({
    select: operation => operation.id === options.watch.operation,
    build: () => ({
      phase: 'observe',
      name: `keep-awake-${options.watch.operation.replaceAll('.', '-')}`,
      tap: (event: { readonly _tag: string; readonly input: unknown }) => {
        // The only part of the call's input the status shows: its run, worker or thread, decoded and nothing else.
        const subject = Option.getOrNull(
          Option.flatMap(decodeSubject(event.input), fields => Option.fromUndefinedOr(fields.runId ?? fields.workerId ?? fields.threadId)),
        )
        // Two runs driven at once are two holders: the subject is part of the key, so each releases its own.
        const key = subject === null ? options.watch.operation : `${options.watch.operation}:${subject}`
        if (event._tag === 'Started') {
          return options.keepAwake.retain({ key, label: options.watch.label, operation: options.watch.operation, subject })
        }
        // Unary calls end `Succeeded` or `Failed`; a stream ends `Completed` or `Failed`.
        if (event._tag === 'Succeeded' || event._tag === 'Completed' || event._tag === 'Failed') return options.keepAwake.release(key)
        return Effect.void
      },
    }),
  })

/** One doctor finding, as much of it as this plugin reads and writes back. */
interface DoctorFindingView {
  readonly check: string
  readonly status: 'ok' | 'warn' | 'fail' | 'skipped'
  readonly summary: string
  readonly hint: string | null
}

/** The doctor report, as much of it as this plugin reads and writes back. */
interface DoctorReportView {
  readonly worst: 'ok' | 'warn' | 'fail'
  readonly findings: ReadonlyArray<DoctorFindingView>
}

const worstOf = (findings: ReadonlyArray<DoctorFindingView>): 'ok' | 'warn' | 'fail' =>
  findings.some(finding => finding.status === 'fail') ? 'fail' : findings.some(finding => finding.status === 'warn') ? 'warn' : 'ok'

/**
 * Keeps the machine awake while notrecode works on it: one OS assertion, reference-counted over the operations that mean
 * work is in flight, released when the last piece ends, when the plugin's scope closes and when this process exits.
 * It observes those operations, so it never changes what they do: a hold that cannot start is recorded for
 * `keepAwake.status` and `notre doctor` and the work continues.
 */
export const keepAwakePlugin = (options: KeepAwakeOptions = {}) =>
  definePlugin({
    id: 'keep-awake',
    version: '0.1.0',
    operations: [keepAwakeStatus],
    setup: Effect.gen(function* () {
      const inhibitor = yield* SleepInhibitor
      const mode = options.mode ?? 'auto'
      const keepAwake = yield* makeKeepAwake({
        inhibitor,
        enabled: mode !== 'off',
        keepDisplayAwake: options.keepDisplayAwake ?? false,
        systemSleepOnAc: options.systemSleepOnAc ?? false,
      })

      // `on`: the machine stays awake for the whole generation, work or not.
      if (mode === 'on') {
        yield* keepAwake.retain({ key: 'keep-awake:on', label: 'the plugin is set to on', operation: 'keep-awake', subject: null })
      }

      return [
        contribute(keepAwakeStatus).impl({ name: 'status', run: () => keepAwake.status }),
        // The status-bar chip (`statusbar.items`): a kernel without the layout plugin skips the declaration and still loads.
        contributeUi({ plugin: 'keep-awake', entries: [keepAwakeChip] }),
        ...(options.watched ?? defaultWatched).map(watch => observe({ watch, keepAwake })),
        // The doctor is another plugin: `contributeEach` selects it by id, so this plugin loads without it (no cycle).
        contributeEach({
          select: operation => operation.id === 'installation.doctor',
          build: () => ({
            phase: 'finalize',
            name: 'inhibitor',
            map: (report: DoctorReportView) =>
              Effect.map(inhibitor.unavailable, (unavailable): DoctorFindingView => {
                // A missing tool is an optional feature, not a broken chat: this is the one place it surfaces.
                if (Option.isSome(unavailable)) return { check: 'inhibitor', status: 'warn', summary: unavailable.value.summary, hint: unavailable.value.hint }
                return { check: 'inhibitor', status: 'ok', summary: `${inhibitor.kind} holds a run in flight; no hold has failed here`, hint: null }
              }).pipe(
                Effect.map(finding => {
                  const findings = [...report.findings, finding]
                  return { worst: worstOf(findings), findings }
                }),
              ),
          }),
        }),
      ]
    }),
  })

/**
 * The plugin bound to this machine's real inhibitor: what the runtime's built-in loads, and what a system test boots.
 * The layer's scope is the plugin's, so every held child dies when the generation unloads.
 */
export const systemKeepAwakePlugin = (options: KeepAwakeOptions = {}, commands?: InhibitorCommands) => {
  const plugin = keepAwakePlugin(options)
  return {
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    // The layer is built in the generation's scope, so a held child outlives setup and dies when the plugin unloads.
    setup: Effect.gen(function* () {
      const services = yield* Layer.build(systemInhibitorLayer({ commands }))
      return yield* Effect.provideService(plugin.setup, SleepInhibitor, Context.get(services, SleepInhibitor))
    }),
  }
}
