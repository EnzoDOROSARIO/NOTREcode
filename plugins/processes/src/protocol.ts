import { Schema } from 'effect'
import type { Path } from 'effect'
import { Ports, ProcessName, RestartPolicy, TerminalSize } from './contracts.ts'

/**
 * Wire protocol between the plugin and its supervisor: newline-free JSON files exchanged through a control directory,
 * plus a registration file that says where the supervisor lives. Bumping `supervisorProtocol` changes the file
 * layout or the request/response shape; the plugin and supervisor always ship together.
 */
export const supervisorProtocol = 2

/** The main file a supervisor keeps: pid, protocol version, build, home and start time. */
export const Registration = Schema.Struct({
  pid: Schema.Int,
  protocol: Schema.Int,
  /** Which code it runs (`supervisorBuild`). Absent from a supervisor started before builds were recorded: an older build. */
  build: Schema.optionalKey(Schema.String),
  /** Whether it answers an `idleOnly` shutdown; absent from a supervisor that would stop what runs. */
  idleShutdown: Schema.optionalKey(Schema.Boolean),
  startedAt: Schema.Int,
  home: Schema.String,
})
export type Registration = typeof Registration.Type

export const PingInfo = Schema.Struct({
  pid: Schema.Int,
  protocol: Schema.Int,
  startedAt: Schema.Int,
  home: Schema.String,
  /** How many records the supervisor holds, `running` ones included. */
  processes: Schema.Int,
  running: Schema.Int,
})
export type PingInfo = typeof PingInfo.Type

/** A lock file's content: who claimed the supervisor slot and when. */
const LockFile = Schema.Struct({ pid: Schema.Int, startedAt: Schema.Int })
type LockFile = typeof LockFile.Type

export const startRequest = Schema.Struct({
  name: ProcessName,
  command: Schema.String,
  cwd: Schema.String,
  thread: Schema.NullOr(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
  ports: Ports,
  restart: RestartPolicy,
  /** Run it on a pseudo-terminal of this size instead of pipes. */
  terminal: Schema.NullOr(TerminalSize),
})
export type StartRequest = typeof startRequest.Type

/** Keys typed into a terminal, as the terminal sends them (escape sequences included). */
export const InputRequest = Schema.Struct({ name: ProcessName, data: Schema.String })

export const ResizeRequest = Schema.Struct({ name: ProcessName, size: TerminalSize })

export const WireRequest = Schema.Struct({
  /** Unique per call; names the response file. */
  id: Schema.String,
  op: Schema.Literals(['ping', 'start', 'list', 'get', 'stop', 'restart', 'shutdown', 'input', 'resize']),
  /** The op's input, JSON-encoded: the supervisor decodes it with that op's schema, so a mismatch fails loudly. */
  input: Schema.String,
})
export type WireRequest = typeof WireRequest.Type

export const WireResponse = Schema.Struct({
  id: Schema.String,
  /** `value` when `ok`, else the domain error the supervisor reported, both JSON-encoded with the shared schemas. */
  ok: Schema.Boolean,
  value: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
})
export type WireResponse = typeof WireResponse.Type

/** Absolute paths one installation's supervisor owns. Everything lives under `<home>/processes`. */
export const processPaths = (path: Path.Path, home: string) => {
  const root = path.join(path.resolve(home), 'processes')
  const control = path.join(root, 'control')
  return {
    home: path.resolve(home),
    root,
    control,
    logs: path.join(root, 'logs'),
    database: path.join(root, 'processes.db'),
    /** Rewritten after each write to the table, so a watcher knows when to read it (`table-mark.ts`). */
    mark: path.join(root, 'processes.mark'),
    registration: path.join(root, 'supervisor.json'),
    lock: path.join(root, 'supervisor.lock'),
    daemonLog: path.join(root, 'supervisor.log'),
    request: (id: string) => path.join(control, `${id}.req`),
    response: (id: string) => path.join(control, `${id}.res`),
    pendingRequest: (id: string) => path.join(control, `${id}.req.tmp`),
    pendingResponse: (id: string) => path.join(control, `${id}.res.tmp`),
  }
}
export type ProcessPaths = ReturnType<typeof processPaths>

/** `idleOnly`: stop only when nothing runs. A supervisor started before this field existed ignores it and stops everything. */
export const ShutdownRequest = Schema.Struct({ idleOnly: Schema.optionalKey(Schema.Boolean) })

/** `running`: how many processes kept an `idleOnly` shutdown from happening; absent when the supervisor stops. */
export const ShutdownResult = Schema.Struct({ stopped: Schema.Array(Schema.String), running: Schema.optionalKey(Schema.Int) })

/** What `processes.logs` reads back from a log file. */
export const logWindow = { defaultTail: 200, maxTailBytes: 256 * 1024 }
