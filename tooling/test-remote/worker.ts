/* oxlint-disable antislop/no-export-bag -- this module is the one worker-configuration seam: the entry point and the tests share the parsers and the file schema. */
import { Schema } from 'effect'

/**
 * The workers a run fans its shards out to. No machine is named here: which hosts a person has is theirs, so the list
 * comes from `MAOCODE_TEST_REMOTE_WORKERS` (`name=ssh-target` pairs), from `MAOCODE_TEST_REMOTE_WORKER` plus
 * `MAOCODE_TEST_REMOTE_SSH` for one, or from the untracked `.maocode/test-workers.json`. With none of the three the run
 * refuses and says where to configure one — never a fall back to a host this harness was once built against.
 */

export interface RemoteWorker {
  readonly workerId: string
  readonly sshTarget: string
}

export type RemoteWorkers =
  | { readonly _tag: 'Workers'; readonly workers: ReadonlyArray<RemoteWorker> }
  | { readonly _tag: 'Unconfigured'; readonly message: string; readonly hint: string }
  | { readonly _tag: 'Invalid'; readonly message: string; readonly hint: string }

const workerIdPattern = /^[a-z0-9][\w-]*$/iu
const sshTargetPattern = /^(?:[\w.-]+@)?[a-z0-9][\w.-]*$/iu

const workersHint =
  'Set MAOCODE_TEST_REMOTE_WORKERS="worker-a=you@worker-a,worker-b=you@worker-b", or write the same list to the untracked ' +
  '.maocode/test-workers.json as {"workers":[{"name":"worker-a","ssh":"you@worker-a"}]}. Neither is committed.'

/** The untracked file that carries the same list as the environment variable, so a repeated run need not retype it. */
const workersFileSchema = Schema.fromJsonString(
  Schema.Struct({
    workers: Schema.Array(Schema.Struct({ name: Schema.String, ssh: Schema.String })),
  }),
)

interface WorkerPair {
  readonly name: string
  readonly ssh: string
}

/** One validated fleet member, or the reason the pair cannot be enrolled. */
const toWorker = (pair: WorkerPair, source: string) => {
  const workerId = pair.name.trim()
  const sshTarget = pair.ssh.trim()
  if (!workerIdPattern.test(workerId))
    return {
      _tag: 'Invalid',
      message: `${source} names an unusable worker "${workerId}"`,
      hint: 'Start each name with a letter or digit and use letters, digits, `_` or `-`.',
    } satisfies RemoteWorkers
  if (!sshTargetPattern.test(sshTarget))
    return {
      _tag: 'Invalid',
      message: `${source} gives "${workerId}" an unusable ssh target`,
      hint: 'Use an SSH alias or user@host.',
    } satisfies RemoteWorkers
  return { _tag: 'Workers', workers: [{ workerId, sshTarget }] } satisfies RemoteWorkers
}

/** The list itself, read the same way whichever of the two sources carried it. */
const parseWorkerPairs = (pairs: ReadonlyArray<WorkerPair>, source: string): RemoteWorkers => {
  const workers: Array<RemoteWorker> = []
  for (const pair of pairs) {
    const worker = toWorker(pair, source)
    if (worker._tag !== 'Workers') return worker
    const [member] = worker.workers
    if (member !== undefined && workers.some(existing => existing.workerId === member.workerId))
      return { _tag: 'Invalid', message: `${source} names "${member.workerId}" twice`, hint: 'Give each worker its own name.' }
    if (member !== undefined) workers.push(member)
  }
  if (workers.length === 0) return { _tag: 'Invalid', message: `${source} names no worker`, hint: workersHint }
  return { _tag: 'Workers', workers }
}

/** `name=ssh-target` pairs, the shape `MAOCODE_TEST_REMOTE_WORKERS` takes. */
export const parseWorkerList = (raw: string, source = 'MAOCODE_TEST_REMOTE_WORKERS'): RemoteWorkers => {
  const pairs: Array<WorkerPair> = []
  for (const entry of raw.split(',')) {
    const pair = entry.trim()
    if (pair === '') continue
    const separator = pair.indexOf('=')
    if (separator === -1) return { _tag: 'Invalid', message: `${source} entry "${pair}" names no ssh target`, hint: workersHint }
    pairs.push({ name: pair.slice(0, separator), ssh: pair.slice(separator + 1) })
  }
  return parseWorkerPairs(pairs, source)
}

/** The workers file's own contents, decoded once. A file that is not that JSON is a refusal that names itself. */
export const parseWorkersFile = (text: string, source = '.maocode/test-workers.json'): RemoteWorkers => {
  const decoded = Schema.decodeUnknownResult(workersFileSchema)(text)
  if (decoded._tag === 'Failure')
    return {
      _tag: 'Invalid',
      message: `${source} is not a list of workers: ${decoded.failure.message}`,
      hint: 'Write {"workers":[{"name":"worker-a","ssh":"you@worker-a"}]} there.',
    }
  return parseWorkerPairs(decoded.success.workers, source)
}

/**
 * The workers this run enrolls, from configuration only. `MAOCODE_TEST_REMOTE_WORKERS` wins, then the one-worker pair
 * `MAOCODE_TEST_REMOTE_WORKER` + `MAOCODE_TEST_REMOTE_SSH`, then the contents of `.maocode/test-workers.json` when that
 * file exists (the entry point reads it). Nothing configured is `Unconfigured`, with the hint saying where to put one.
 */
export const parseRemoteWorkers = (input: {
  readonly workers: string | undefined
  readonly worker: string | undefined
  readonly ssh: string | undefined
  readonly file: string | undefined
}): RemoteWorkers => {
  const listed = input.workers?.trim() ?? ''
  if (listed !== '') return parseWorkerList(listed)

  const workerId = input.worker?.trim() ?? ''
  const sshTarget = input.ssh?.trim() ?? ''
  if (workerId !== '' || sshTarget !== '') {
    if (workerId === '')
      return {
        _tag: 'Invalid',
        message: 'MAOCODE_TEST_REMOTE_SSH is set but MAOCODE_TEST_REMOTE_WORKER is not',
        hint: 'Name the worker this ssh target enrolls as, or put both in .maocode/test-workers.json.',
      }
    if (sshTarget === '')
      return {
        _tag: 'Invalid',
        message: 'MAOCODE_TEST_REMOTE_WORKER is set but MAOCODE_TEST_REMOTE_SSH is not',
        hint: 'Name the ssh alias or user@host that worker answers on; there is no default machine.',
      }
    return toWorker({ name: workerId, ssh: sshTarget }, 'MAOCODE_TEST_REMOTE_WORKER')
  }

  const file = input.file?.trim() ?? ''
  if (file !== '') return parseWorkersFile(file)

  return { _tag: 'Unconfigured', message: 'no remote worker is configured', hint: workersHint }
}

/** Why a shard holds the machine it runs on awake: both tools record this one line. */
/** Why a shard holds the machine it runs on awake: both tools record this one line. */
export const keepAwakeWhy = 'maocode test shard'

/** The programs a worker found on its PATH; an absent one is a tool that machine does not have. */
export interface KeepAwakeTools {
  readonly systemdInhibit?: string | undefined
  readonly caffeinate?: string | undefined
}

export type KeepAwakeKind = 'systemd-inhibit' | 'caffeinate' | 'none'

export interface KeepAwake {
  readonly kind: KeepAwakeKind
  readonly argv: ReadonlyArray<string>
  readonly note: string
}

export const keepAwakeFor = (input: { readonly platform: string; readonly tools: KeepAwakeTools; readonly shard: ReadonlyArray<string> }): KeepAwake => ({
  kind: 'none',
  argv: input.shard,
  note: '',
})
