import { fleetEnroll, fleetWorkers } from '@maocode/fleet/contracts'
import type { RuntimeShape } from '@maocode/runtime'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { invokeServer, serverTarget } from '../remote.ts'
import { withCoreRuntime } from '../runtime.ts'

/** A fleet command drives the coordinator hosted by `mao serve`; this installation must have it enabled. */
const requireFleet = (runtime: RuntimeShape) =>
  runtime.config.fleet.enabled
    ? Effect.void
    : Effect.fail(
        cliErrors.failure(
          'fleet is not enabled in this installation',
          'Set "fleet": { "enabled": true } in ~/.maocode/config.json, then start the coordinator with `mao serve` and retry.',
        ),
      )

interface FleetCommandOptions {
  /** `mao serve` address when it is not the one config names (`--port 0` printed another). */
  readonly url: string | undefined
}

/** Issues an enrollment token on the running coordinator and prints the command for the other machine. */
const enroll = (options: FleetCommandOptions) =>
  withCoreRuntime(
    ({ runtime }) =>
      Effect.gen(function* () {
        yield* requireFleet(runtime)
        const out = yield* Output
        const enrollment = yield* invokeServer(yield* serverTarget({ url: options.url }), fleetEnroll, {})
        yield* render(enrollment, out.line(`mao worker join ${enrollment.url} --token ${enrollment.token}`))
        yield* out.status(`the token stays valid for ${Math.round(enrollment.expiresInMs / 1000)} s; run this again for a fresh one`)
      }),
    { pluginLoad: 'off' },
  )

/** The workers connected to the running coordinator, with what they advertise and how much they already cached. */
const workers = (options: FleetCommandOptions) =>
  withCoreRuntime(
    ({ runtime }) =>
      Effect.gen(function* () {
        yield* requireFleet(runtime)
        const out = yield* Output
        const connected = yield* invokeServer(yield* serverTarget({ url: options.url }), fleetWorkers, {})
        const line = (worker: (typeof connected)[number]) =>
          out.line(
            [
              worker.id,
              `${worker.slots} slots`,
              `${worker.cpus} cpus`,
              `tools ${worker.tools.join(',')}`,
              worker.platform,
              `${worker.cachedBlobs} cached blobs`,
            ].join('\t'),
          )
        yield* render(
          connected,
          connected.length === 0
            ? out.line('no workers connected; run the join command `mao fleet enroll` printed on the other machine.')
            : Effect.forEach(connected, line, { discard: true }),
        )
      }),
    { pluginLoad: 'off' },
  )

/** The fleet commands, grouped so the module has one export. */
export const fleet = { require: requireFleet, enroll, workers }
