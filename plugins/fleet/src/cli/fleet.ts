import { type CliFailure, defineCliCommand, failure, Output, render, Server, type ServerTarget } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { fleetEnroll, fleetWorkers } from '../contracts.ts'

const disabled = () =>
  failure('fleet is not enabled in this installation', 'Run `mao config set fleet.enabled true`, then start the coordinator with `mao serve` and retry.')

/**
 * A disabled plugin explains how to enable it instead of answering "unknown operation": the fleet coordinator rides on
 * the running server, so the server that hosts it decides. A fleet that is off there raises `not_found`, and the address
 * or token this installation is missing raises its own failure before the call is made (both end up naming `mao serve`,
 * the fix for either, and the command the person typed, so the hint is about the fleet and not about a generic server).
 */
export const onFleet = <A>(call: Effect.Effect<A, CliFailure>): Effect.Effect<A, CliFailure> =>
  call.pipe(
    Effect.catchIf(
      error => error.code === 'not_found',
      () => disabled(),
    ),
    // The coordinator is a feature of the running server, so "this installation has no server token" means the fleet
    // has nowhere to answer from. Say the fleet, not the generic server, or the person looks for a server they do not want.
    Effect.catchIf(
      error => error.code === 'operation_failed' && /no server token/u.test(error.message),
      () =>
        failure(
          "the fleet coordinator runs on this installation's server, and this installation has no server token yet",
          'Run `mao config set fleet.enabled true`, then `mao serve`: it hosts the coordinator and mints its own token. For a coordinator on another machine, pair it with `mao servers add` here first.',
        ),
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
    // Totals summed from the rows above, never a guess: a coordinator with no worker reports none, not zero capacity.
    const total = (pick: (worker: (typeof connected)[number]) => number) => connected.reduce((sum, worker) => sum + pick(worker), 0)
    yield* render(
      connected,
      connected.length === 0
        ? out.line('no workers connected; run the join command `mao fleet enroll` printed on the other machine.')
        : Effect.gen(function* () {
            yield* Effect.forEach(connected, line, { discard: true })
            yield* out.status(
              `${connected.length} worker${connected.length === 1 ? '' : 's'} · ${total(worker => worker.slots)} slots · ${total(worker => worker.cpus)} cpus · ${total(worker => worker.cachedBlobs)} cached blobs · \`mao tests run\` plans against these`,
            )
          }),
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
