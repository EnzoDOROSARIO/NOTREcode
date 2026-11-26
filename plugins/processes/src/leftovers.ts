import { contribute, Kernel, whenLoaded } from '@maocode/kernel'
import { leftoverFailure, leftoversReap, leftoversScan } from '@maocode/leftovers/contracts'
import type { Leftover, Outcome } from '@maocode/leftovers/contracts'
import { Effect } from 'effect'
import { processesList, processesStop } from './contracts.ts'

/**
 * The processes side of the leftovers seam: a record the supervisor marked `orphaned` (the process is alive but its
 * output is no longer captured, because the supervisor that owned it restarted). The age threshold is not applied: lost
 * output makes it a leftover at once. Only records this installation's supervisor holds are listed, and removal stops
 * through `processes.stop`, never by signalling a pid.
 */
const scan = () =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const processes = yield* kernel.invoke(processesList, {})
    return processes
      .filter(record => record.status === 'orphaned')
      .map((record): Leftover => ({
        id: `process:${record.name}`,
        kind: 'process',
        title: record.name,
        detail: `${record.command} (pid ${record.pid ?? 'gone'}) is alive but its output is no longer captured; removing stops it through processes.stop`,
        since: record.updatedAt,
        removable: true,
        blocker: null,
      }))
  }).pipe(Effect.withSpan('leftovers scan processes'), Effect.mapError(leftoverFailure))

const reap = (input: { readonly ids: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const fresh = yield* scan()
    const byId = new Map(fresh.map(item => [item.id, item]))
    return yield* Effect.forEach(
      input.ids,
      (id): Effect.Effect<Outcome> => {
        const item = byId.get(id)
        if (item === undefined || !item.removable) return Effect.succeed({ id, removed: false, message: 'Not a current leftover: run leftovers.list again.' })
        return kernel.invoke(processesStop, { name: id.slice('process:'.length) }).pipe(
          Effect.map((): Outcome => ({ id, removed: true, message: 'Stopped.' })),
          Effect.catch((error): Effect.Effect<Outcome> =>
            Effect.succeed({ id, removed: false, message: `Stopping the process failed: ${leftoverFailure(error).message}` }),
          ),
        )
      },
      { concurrency: 2 },
    )
  }).pipe(Effect.withSpan('leftovers reap processes'), Effect.mapError(leftoverFailure))

/** Contributed by the processes plugin under kind `process`, only when the leftovers plugin is loaded too. */
export const processLeftovers = [
  whenLoaded(contribute(leftoversScan).impl({ name: 'processes', match: { keys: ['process'] }, run: scan })),
  whenLoaded(contribute(leftoversReap).impl({ name: 'processes', match: { keys: ['process'] }, run: reap })),
]
