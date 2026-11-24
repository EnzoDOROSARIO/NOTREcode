import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const mutates = 'Mutates running processes: runs only when the user asked for this change.'

/** A process the supervisor owns. `orphaned` means a supervisor restart found the pid alive but lost its output pipes. */
export const processStatuses = ['running', 'exited', 'failed', 'stopped', 'orphaned'] as const

/** What the supervisor does when the process exits: nothing, only on a nonzero exit, or always. */
export const restartPolicies = ['never', 'on-failure', 'always'] as const

export const ProcessName = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200))
/** Named ports are exported to the process as `MAOCODE_PORT_<NAME>`; `workspaces.recipe` allocates them per workspace. */
export const Ports = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*$/u)),
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
)

export const RestartPolicy = Schema.Struct({
  policy: Schema.Literals(restartPolicies),
  /** Automatic restarts allowed before the supervisor gives up. Default 3. */
  maxRestarts: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
})
export type RestartPolicy = typeof RestartPolicy.Type

export const Process = Schema.Struct({
  /** The unique, idempotent key: starting a name that already runs returns the running process. */
  name: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  /** Environment the caller set. The supervisor's own environment is inherited underneath. */
  env: Schema.Record(Schema.String, Schema.String),
  ports: Ports,
  restart: RestartPolicy,
  status: Schema.Literals(processStatuses),
  pid: Schema.NullOr(Schema.Int),
  /** Exit code of the last run; `null` while running or when a signal ended it before any code. */
  exitCode: Schema.NullOr(Schema.Int),
  /** Automatic restarts done so far. */
  restarts: Schema.Int,
  startedAt: Schema.Int,
  updatedAt: Schema.Int,
  /** Absolute path of the append-only output log that `processes.logs` and `processes.follow` read. */
  log: Schema.String,
  /** Why it is not running, when it is not. */
  note: Schema.NullOr(Schema.String),
})
export type Process = typeof Process.Type

export class ProcessNotFound extends Schema.TaggedError<ProcessNotFound>()('ProcessNotFound', {
  name: Schema.String,
  hint: Schema.String,
}) {}

/** The command could not be started at all: missing shell, cwd or executable. */
export class ProcessStartFailed extends Schema.TaggedError<ProcessStartFailed>()('ProcessStartFailed', {
  name: Schema.String,
  command: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Killing the process group failed (permissions, or the group is gone between the check and the signal). */
export class ProcessSignalFailed extends Schema.TaggedError<ProcessSignalFailed>()('ProcessSignalFailed', {
  name: Schema.String,
  pid: Schema.NullOr(Schema.Int),
  message: Schema.String,
  hint: Schema.String,
}) {}

export class ProcessStorageFailure extends Schema.TaggedError<ProcessStorageFailure>()('ProcessStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The supervisor did not answer a request in time, answered garbage, or lost the response file. */
export class ProcessControlFailure extends Schema.TaggedError<ProcessControlFailure>()('ProcessControlFailure', {
  operation: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** No supervisor is reachable for this installation and it could not be started. */
export class SupervisorUnavailable extends Schema.TaggedError<SupervisorUnavailable>()('SupervisorUnavailable', {
  home: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A request the supervisor could not decode: a version mismatch between the plugin and the supervisor it found. */
export class ProcessRequestInvalid extends Schema.TaggedError<ProcessRequestInvalid>()('ProcessRequestInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** `processes.shutdown` stops every process and the supervisor: it requires an explicit `confirm`. */
export class SupervisorStopNotConfirmed extends Schema.TaggedError<SupervisorStopNotConfirmed>()('SupervisorStopNotConfirmed', {
  hint: Schema.String,
}) {}

/** What the supervisor may report; every tag has a `hint`, so a failure reaches the caller with a recovery path. */
export const DaemonError = Schema.Union([ProcessNotFound, ProcessStartFailed, ProcessSignalFailed, ProcessStorageFailure, ProcessRequestInvalid])
export type DaemonError = typeof DaemonError.Type

/**
 * Every operation reports the same error channel: which failure is possible depends on the call, and a caller that
 * branches on `_tag` should not have to know which subset its contract declared.
 */
export const ProcessesError = Schema.Union([
  ProcessNotFound,
  ProcessStartFailed,
  ProcessSignalFailed,
  ProcessStorageFailure,
  ProcessRequestInvalid,
  ProcessControlFailure,
  SupervisorUnavailable,
])
export type ProcessesError = typeof ProcessesError.Type

export const processesStart = defineOperation({
  id: 'processes.start',
  kind: 'mutation',
  description: `Starts a long-running command (dev server, watcher) under this installation's detached supervisor, so it survives harness restarts and plugin hot reloads. Idempotent by \`name\`: while a process with that name runs, the running one is returned instead of a duplicate. Its output goes to a log that \`processes.logs\` reads. ${mutates}`,
  input: Schema.Struct({
    name: ProcessName,
    command: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4000)).annotate({
      description: 'Shell command line, run with `/bin/sh -c` in `cwd`.',
    }),
    cwd: Schema.optionalKey(Schema.String).annotate({
      description: "Working directory. Defaults to the calling thread's workspace root.",
    }),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)).annotate({
      description: "Extra environment. The supervisor's environment is inherited underneath.",
    }),
    ports: Schema.optionalKey(Ports).annotate({
      description: 'Named ports exported as `MAOCODE_PORT_<NAME>`; pass the `workspaces.recipe` ports of the workspace.',
    }),
    restart: Schema.optionalKey(
      Schema.Struct({
        policy: Schema.optionalKey(Schema.Literals(restartPolicies)),
        maxRestarts: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
      }),
    ).annotate({ description: 'Restart on exit. Default `never`; `on-failure` retries a nonzero exit, `always` retries any exit.' }),
  }),
  output: Process,
  error: ProcessesError,
})

export const processesList = defineOperation({
  id: 'processes.list',
  kind: 'query',
  description: 'Every process this installation has started, running ones first, then by name. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(Process),
  error: ProcessesError,
})

export const processesLogs = defineOperation({
  id: 'processes.logs',
  kind: 'query',
  description: 'The last `tail` lines of a process log plus its current status. Read-only; works for a stopped process too.',
  input: Schema.Struct({
    name: ProcessName,
    tail: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({ description: 'Lines from the end. Default 200.' }),
  }),
  output: Schema.Struct({
    process: Process,
    text: Schema.String,
    /** Byte offset after `text`: pass it as `from` to `processes.follow` to continue without replaying it. */
    cursor: Schema.Int,
    /** The log is longer than the window that was read, so older output is not in `text`. */
    truncated: Schema.Boolean,
  }),
  error: ProcessesError,
})

export const ProcessLogEvent = Schema.Union([
  Schema.TaggedStruct('Snapshot', {
    process: Process,
    /** The tail the caller asked for when it subscribed; empty when it resumed from `from`. */
    text: Schema.String,
    cursor: Schema.Int,
  }),
  Schema.TaggedStruct('Append', { process: Process, text: Schema.String, cursor: Schema.Int }),
  Schema.TaggedStruct('Status', { process: Process }),
])
export type ProcessLogEvent = typeof ProcessLogEvent.Type

export const processesFollow = defineOperation({
  id: 'processes.follow',
  kind: 'subscription',
  description:
    'Follows a process log: a `Snapshot` of the requested tail, then an `Append` per new output and a `Status` whenever its status changes. Ends once the process stopped and its output is drained. Pass `from` with a previous cursor to continue a follow without replaying it.',
  input: Schema.Struct({
    name: ProcessName,
    tail: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4096 }))).annotate({ description: 'Snapshot lines. Default 200.' }),
    from: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: 'Byte offset to continue after (a previous `cursor`), so a new follow does not replay output.',
    }),
  }),
  output: ProcessLogEvent,
  error: ProcessesError,
})

export const processesStop = defineOperation({
  id: 'processes.stop',
  kind: 'mutation',
  description: `Stops a process and its whole process group (SIGTERM, then SIGKILL after a grace period) and keeps its record and log. An already stopped process is returned unchanged. ${mutates}`,
  input: Schema.Struct({
    name: ProcessName,
    /** Grace period between SIGTERM and SIGKILL. Default 5 s. */
    timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 }))),
  }),
  output: Process,
  error: ProcessesError,
})

export const processesRestart = defineOperation({
  id: 'processes.restart',
  kind: 'mutation',
  description: `Stops a process if it runs and starts it again with the same command, cwd, environment and ports. Log output is appended. ${mutates}`,
  input: Schema.Struct({ name: ProcessName, timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 }))) }),
  output: Process,
  error: ProcessesError,
})

export const processesShutdown = defineOperation({
  id: 'processes.shutdown',
  kind: 'mutation',
  description: `Stops every process and the supervisor itself, and answers once that supervisor is gone. Requires \`confirm: true\`: running dev servers and watchers stop. The next \`processes.start\` starts a fresh supervisor. ${mutates}`,
  input: Schema.Struct({
    confirm: Schema.Boolean.annotate({ description: 'Must be true: this stops every managed process on the installation.' }),
  }),
  output: Schema.Struct({ stopped: Schema.Array(Schema.String) }),
  error: Schema.Union([SupervisorStopNotConfirmed, ProcessesError]),
})

export const processOperations = [processesStart, processesList, processesLogs, processesFollow, processesStop, processesRestart, processesShutdown] as const
