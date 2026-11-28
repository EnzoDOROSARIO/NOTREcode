import { joinWorker, workerPlatformLayer } from '@maocode/fleet'
import { titleProcess } from '@maocode/host'
import { Effect } from 'effect'
import { Output } from '../output.ts'
import { whenStopped } from '../stop.ts'

/** The worker daemon `mao worker join` runs: fleet's outbound loop with Node's platform layers provided once. */
export interface WorkerJoinOptions {
  readonly url: string
  readonly token: string
  readonly id: string | undefined
  readonly slots: number
  readonly home: string | undefined
  readonly tools: ReadonlyArray<string> | undefined
  readonly labels?: ReadonlyArray<string> | undefined
}

const defaultId = () => `worker-${crypto.randomUUID().slice(0, 8)}`

/**
 * The worker daemon: dials out to the coordinator, enrolls, then serves snapshots, shards and commands until the
 * connection closes. It opens no port and needs no kernel, storage or server of its own.
 */
export const join = (options: WorkerJoinOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    const workerId = options.id ?? defaultId()
    // The coordinator's name for this worker is what an operator matches against `fleet workers`.
    titleProcess(`mao worker ${workerId}`)
    const worker = joinWorker(
      {
        url: options.url,
        token: options.token,
        workerId,
        slots: options.slots,
        home: options.home,
        tools: options.tools,
        labels: options.labels,
      },
      {
        onJoined: out.status(`joined ${options.url} as ${workerId}`),
        onMessage: message =>
          message._tag === 'RunShard'
            ? out.status(`lease ${message.leaseId} running ${message.files.join(' ')}`)
            : message._tag === 'RunCommand'
              ? out.status(`command running ${message.command}`)
              : Effect.void,
      },
    ).pipe(Effect.provide(workerPlatformLayer))
    return yield* Effect.raceFirst(worker, Effect.scoped(whenStopped))
  })
