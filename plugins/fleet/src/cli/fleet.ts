import { type CliFailure, defineCliCommand, failure, Output, render, Server, type ServerTarget } from '@maocode/cli-plugin'
import { presentation } from '@maocode/cli-plugin/presentation'
import { TableLayout } from '@maocode/runtime-contracts/render'
import { Effect, Schema, Terminal } from 'effect'
import { fleetEnroll, fleetWorkers, type WorkerSummary } from '../contracts.ts'

/**
 * What a read says when nothing on this installation hosts a coordinator: the subject an empty result would print, and
 * one command to change that. Both lines fit 80 cells, and the switches the hint does not name are in `mao help fleet`.
 */
const noCoordinator = () => failure('no fleet coordinator on this installation', '`mao config set fleet.enabled true` — then `mao serve` hosts it.')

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
      () => noCoordinator(),
    ),
    // The coordinator is a feature of the running server, so "this installation has no server token" means the fleet
    // has nowhere to answer from. Say the fleet, not the generic server, or the person looks for a server they do not want.
    Effect.catchIf(
      error => error.code === 'operation_failed' && /no server token/u.test(error.message),
      () => noCoordinator(),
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

/** The terminal's cells, or the 80 a pipe and a CI log are readable at: the table is laid out where it is printed. */
const terminalWidth = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns
  return columns > 0 ? columns : 80
})

/**
 * The workers as columns: an id, a count and a comma-joined tool list have no space in them, so the layout keeps them
 * whole and only the prose (`linux arm64`, `3 blobs`) gives cells up on a narrow terminal.
 */
const workerTable = (workers: ReadonlyArray<WorkerSummary>) => ({
  columns: ['worker', 'slots', 'cpus', 'tools', 'platform', 'cached'],
  rows: workers.map(worker => [worker.id, `${worker.slots}`, `${worker.cpus}`, worker.tools.join(','), worker.platform, `${worker.cachedBlobs} blobs`]),
})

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
    // Totals summed from the rows above, never a guess: a coordinator with no worker reports none, not zero capacity.
    const total = (pick: (worker: WorkerSummary) => number) => connected.reduce((sum, worker) => sum + pick(worker), 0)
    yield* render(
      connected,
      connected.length === 0
        ? Effect.forEach(
            presentation.emptyState({
              subject: 'no workers connected',
              scope: 'to this coordinator',
              next: { command: 'mao fleet enroll', why: 'prints the join command for the other machine' },
            }),
            line => out.line(line),
          )
        : Effect.gen(function* () {
            const width = yield* terminalWidth
            const table = TableLayout.lines({ table: workerTable(connected), after: [], width })
            yield* Effect.forEach(table, row => out.line(row.text), { discard: true })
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
