import { contributeEach, type EachContribution } from '@notrecode/kernel/contribution'
import { Effect, Schema } from 'effect'
import type { Machine, TailscaleUnavailable } from './contracts.ts'

/** Computers that can run a fleet worker; phones and tablets cannot, so they are never offered. */
const workerOs = new Set(['macos', 'linux', 'windows', 'freebsd'])

/** `fleet.candidates`' answer, as much of it as this plugin reads and extends (the fleet's own shape, by id). */
const Candidates = Schema.Struct({
  candidates: Schema.Array(Schema.Struct({ name: Schema.String, address: Schema.String, os: Schema.String, online: Schema.Boolean, source: Schema.String })),
  notes: Schema.Array(Schema.Struct({ source: Schema.String, message: Schema.String })),
  self: Schema.optionalKey(Schema.Struct({ name: Schema.String, address: Schema.String })),
})
const decodeCandidates = Schema.decodeUnknownEffect(Candidates)

/** The tailnet computers that are online now: an offline one cannot run the join command. */
const eligible = (machines: ReadonlyArray<Machine>) =>
  machines
    .filter(machine => machine.online && workerOs.has(machine.os.toLowerCase()))
    .map(machine => ({
      name: machine.name,
      address: machine.dnsName === '' ? machine.address : machine.dnsName,
      os: machine.os,
      online: true,
      source: 'tailscale',
    }))

/**
 * Adds this tailnet's online computers to `fleet.candidates` (Tailscale's Machines list feeding the fleet's Add a machine).
 * Selected by id, so the fleet loads without this plugin and this plugin without the fleet. An `around`, so the fleet's
 * own finalize, which leaves out the machines it already knows, runs after it. A tailscale that cannot answer adds one
 * note with its hint instead of failing the list.
 */
export const fleetCandidatesFromTailnet = (
  tailnet: Effect.Effect<{ readonly self: Machine; readonly machines: ReadonlyArray<Machine> }, TailscaleUnavailable>,
): EachContribution =>
  contributeEach({
    select: operation => operation.id === 'fleet.candidates',
    build: () => ({
      phase: 'around',
      name: 'tailscale',
      wrap: next => input => {
        const before = next(input)
        if (!Effect.isEffect(before)) return before
        return Effect.gen(function* () {
          const found = yield* decodeCandidates(yield* before).pipe(Effect.orDie)
          const added = yield* tailnet.pipe(
            Effect.map(status => ({
              candidates: eligible(status.machines),
              notes: [],
              // The address the coordinator can listen on so these computers reach it (Add a machine's one-click fix).
              self: status.self.address === '' ? undefined : { name: status.self.name, address: status.self.address },
            })),
            Effect.catch(error =>
              Effect.succeed({ candidates: [], notes: [{ source: 'tailscale', message: `${error.message}. ${error.hint}` }], self: undefined }),
            ),
          )

          const merged = { candidates: [...found.candidates, ...added.candidates], notes: [...found.notes, ...added.notes] }
          const self = found.self ?? added.self
          return self === undefined ? merged : { ...merged, self }
        })
      },
    }),
  })
