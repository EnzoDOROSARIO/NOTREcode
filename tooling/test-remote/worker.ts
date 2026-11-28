/* oxlint-disable antislop/no-export-bag -- this module is the one worker-name seam: the entry point and the tests share the defaults and the parsers. */
/** The worker a run enrolls when MAOCODE_TEST_REMOTE_WORKER is unset: the CachyOS VPS this harness was built against. */
export const defaultWorkerId = 'cachyos'

/** The SSH target a run reaches when MAOCODE_TEST_REMOTE_SSH is unset: the same worker. */
const defaultSshTarget = 'astahmer@cachyos-x8664-alex'

const workerIdPattern = /^[a-z0-9][\w-]*$/iu
const sshTargetPattern = /^(?:[\w.-]+@)?[a-z0-9][\w.-]*$/iu

/** Whether a name is one the fleet can enroll and address (`cachyos`, `m1-perso`, `worker_2`). */
const isWorkerId = (raw: string) => workerIdPattern.test(raw.trim())

/** The worker id a run enrolls, or undefined when the configured value is not one the fleet can name. */
export const parseWorkerId = (raw: string | undefined) => {
  const configured = raw?.trim() ?? ''
  if (configured === '') return defaultWorkerId
  return isWorkerId(configured) ? configured : undefined
}

export interface RemoteWorker {
  readonly workerId: string
  readonly sshTarget: string
}

export type RemoteWorkers =
  | { readonly _tag: 'Workers'; readonly workers: ReadonlyArray<RemoteWorker> }
  | { readonly _tag: 'Invalid'; readonly message: string; readonly hint: string }

const workersHint = 'Use name=ssh-target pairs, such as cachyos=astahmer@cachyos-x8664-alex,m1=m1-perso,pi=raspberrypi@raspberrypi.'

/**
 * The workers this run fans its shards out to. `MAOCODE_TEST_REMOTE_WORKERS` names several as `name=ssh-target` pairs;
 * without it, `MAOCODE_TEST_REMOTE_WORKER` and `MAOCODE_TEST_REMOTE_SSH` keep naming the single worker the harness has
 * always enrolled, so one remote machine still needs no new variable.
 */
export const parseRemoteWorkers = (input: {
  readonly workers: string | undefined
  readonly worker: string | undefined
  readonly ssh: string | undefined
}): RemoteWorkers => {
  const configured = input.workers?.trim() ?? ''
  if (configured === '') {
    const workerId = parseWorkerId(input.worker)
    if (workerId === undefined)
      return {
        _tag: 'Invalid',
        message: 'invalid MAOCODE_TEST_REMOTE_WORKER',
        hint: 'Use a short worker name, such as cachyos or m1-perso.',
      }
    const sshTarget = input.ssh?.trim() ?? ''
    const target = sshTarget === '' ? defaultSshTarget : sshTarget
    if (!sshTargetPattern.test(target)) return { _tag: 'Invalid', message: 'invalid MAOCODE_TEST_REMOTE_SSH', hint: 'Use an SSH alias or user@host.' }
    return { _tag: 'Workers', workers: [{ workerId, sshTarget: target }] }
  }
  const workers: Array<RemoteWorker> = []
  for (const entry of configured.split(',')) {
    const pair = entry.trim()
    if (pair === '') continue
    const separator = pair.indexOf('=')
    if (separator === -1) return { _tag: 'Invalid', message: `MAOCODE_TEST_REMOTE_WORKERS entry "${pair}" names no ssh target`, hint: workersHint }
    const workerId = pair.slice(0, separator).trim()
    const sshTarget = pair.slice(separator + 1).trim()
    if (!isWorkerId(workerId))
      return {
        _tag: 'Invalid',
        message: `MAOCODE_TEST_REMOTE_WORKERS names an unusable worker "${workerId}"`,
        hint: 'Start each name with a letter or digit and use letters, digits, `_` or `-`.',
      }
    if (workers.some(worker => worker.workerId === workerId))
      return { _tag: 'Invalid', message: `MAOCODE_TEST_REMOTE_WORKERS names "${workerId}" twice`, hint: 'Give each worker its own name.' }
    if (!sshTargetPattern.test(sshTarget))
      return {
        _tag: 'Invalid',
        message: `MAOCODE_TEST_REMOTE_WORKERS gives "${workerId}" an unusable ssh target`,
        hint: 'Use an SSH alias or user@host.',
      }
    workers.push({ workerId, sshTarget })
  }
  if (workers.length === 0) return { _tag: 'Invalid', message: 'MAOCODE_TEST_REMOTE_WORKERS names no worker', hint: workersHint }
  return { _tag: 'Workers', workers }
}
