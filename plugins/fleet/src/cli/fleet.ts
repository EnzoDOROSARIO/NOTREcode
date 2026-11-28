import { type CliFailure, defineCliCommand, failure, Output, render, Server, type ServerTarget } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { fleetEnroll, fleetWorkers } from '../contracts.ts'

const disabled = () =>
  failure('fleet is not enabled in this installation', 'Run `mao config set fleet.enabled true`, then start the coordinator with `mao serve` and retry.')

/**
 * A disabled plugin explains how to enable it instead of answering "unknown operation": the fleet coordinator rides on
 * the running server, so the server that hosts it decides. A fleet that is off there raises `not_found`, and the address
 * or token this installation is missing raises its own failure first (both name `mao serve`, the fix for either).
 */
export const onFleet = <A>(call: Effect.Effect<A, CliFailure>): Effect.Effect<A, CliFailure> =>
  call.pipe(
    Effect.catchIf(
      error => error.code === 'not_found',
      () => disabled(),
    ),
  )

/** `mao serve` address when it is not `server.host:server.port` (after `mao serve --port 0`). */
const urlFlag = Schema.optionalKey(
  Schema.String.annotate({
    description: '`mao serve` address when it is not server.host:server.port (for example after `mao serve --port 0`).',
  }),
)

const noFields = Schema.Struct({})

const targetOf = (flags: { readonly url?: string | undefined }): ServerTarget => (flags.url === undefined ? {} : { url: flags.url })

/** Issues an enrollment token on the running coordinator and prints the command for the other machine. */
const enroll = (options: { readonly target: ServerTarget }) =>
  Effect.gen(function* () {
    const server = yield* Server
    const out = yield* Output
    const enrollment = yield* onFleet(server.invoke(fleetEnroll, {}, options.target))
    yield* render(enrollment, out.line(`mao worker join ${enrollment.url} --token ${enrollment.token}`))
    yield* out.status(`the token stays valid for ${Math.round(enrollment.expiresInMs / 1000)} s; run this again for a fresh one`)
  })

/** The workers connected to the running coordinator, with what they advertise and how much they already cached. */
const workers = (options: { readonly target: ServerTarget }) =>
  Effect.gen(function* () {
    const server = yield* Server
    const out = yield* Output
    const connected = yield* onFleet(server.invoke(fleetWorkers, {}, options.target))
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
  })

/** `mao fleet enroll`: the token and the join line for the machine that will run the work. */
export const fleetEnrollCommand = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({ url: urlFlag }),
  run: ({ flags }) => enroll({ target: targetOf(flags) }),
})

export const fleetWorkersCommand = defineCliCommand({
  args: noFields,
  flags: Schema.Struct({ url: urlFlag }),
  run: ({ flags }) => workers({ target: targetOf(flags) }),
})
