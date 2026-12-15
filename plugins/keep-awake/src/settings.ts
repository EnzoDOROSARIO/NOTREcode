import { Schema } from 'effect'

/** One operation whose call means this machine is doing work, and the words the status uses for it. */
export interface KeepAwakeWatch {
  readonly operation: string
  readonly label: string
}

/** What makes a machine stay awake: a run driven here, and work fanned out to fleet workers. */
export const defaultWatched: ReadonlyArray<KeepAwakeWatch> = [
  // Every durable run this process drives: an agent turn (`agent.turn`), a `notre serve` run resumed after a restart.
  { operation: 'runs.drive', label: 'a run in flight' },
  // A command on a fleet worker, a program streamed on one: the controller waits while the worker runs.
  { operation: 'fleet.run', label: 'a command on a fleet worker' },
  { operation: 'fleet.exec', label: 'a program streamed on a fleet worker' },
  // A test run split across workers, and the shards it waits on.
  { operation: 'tests.run', label: 'a test run across workers' },
]

/** What `plugins.builtin.keep-awake.config` holds. */
export const KeepAwakeSettings = Schema.Struct({
  /** `auto` (default): hold only while a run, a fleet command or a test run is in flight; `on`: the whole process; `off`: never. */
  mode: Schema.optionalKey(Schema.Literals(['auto', 'on', 'off'])).annotate({
    description:
      '`auto` (default) holds only while a run, a fleet command or a test run is in flight here, so a one-shot query holds nothing; `on` keeps the machine awake for the whole process; `off` never holds.',
  }),
  /** Also keep the display awake. Default false. */
  keepDisplayAwake: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Also keep the display awake. Default false: only idle sleep is prevented.' }),
  /** macOS: also prevent system sleep, which `caffeinate -s` applies on AC power. Default false. */
  systemSleepOnAc: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'macOS only: also prevent system sleep, which `caffeinate -s` applies on AC power. Default false.',
  }),
  /** The operations whose call means this machine is doing work: their ids, with the words the status shows. */
  watched: Schema.optionalKey(Schema.Array(Schema.Struct({ operation: Schema.NonEmptyString, label: Schema.NonEmptyString }))).annotate({
    description: `The operations whose call means this machine is doing work, by id, with the words keepAwake.status shows. Default: ${defaultWatched.map(watch => watch.operation).join(', ')}.`,
  }),
  /** The programs to run instead of the ones on PATH, by platform: `caffeinate` (macOS), `systemdInhibit` (Linux), `powershell` (Windows). */
  commands: Schema.optionalKey(
    Schema.Struct({
      caffeinate: Schema.optionalKey(Schema.NonEmptyString),
      systemdInhibit: Schema.optionalKey(Schema.NonEmptyString),
      powershell: Schema.optionalKey(Schema.NonEmptyString),
    }),
  ).annotate({
    description: 'The programs to run instead of the ones on PATH, by platform: `caffeinate` (macOS), `systemdInhibit` (Linux), `powershell` (Windows).',
  }),
})
export type KeepAwakeSettings = typeof KeepAwakeSettings.Type
