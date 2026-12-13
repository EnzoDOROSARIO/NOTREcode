import { Effect, Schema } from 'effect'

/**
 * A fleet config is the one file the owner writes: which machines exist, where their checkouts and worktrees live, how
 * many agent sessions each may run, and which branches a read-only host must have relayed. Nothing here names a machine
 * or a path, so this tool can be versioned while the owner's `fleet.json` stays outside the repository.
 */

export class FleetConfigInvalid extends Schema.TaggedError<FleetConfigInvalid>()('FleetConfigInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const HostSchema = Schema.Struct({
  name: Schema.String,
  transport: Schema.Literals(['local', 'ssh']),
  target: Schema.optionalKey(Schema.String),
  repo: Schema.String,
  worktrees: Schema.String,
  logs: Schema.String,
  sessions: Schema.Number,
  roles: Schema.optionalKey(Schema.Array(Schema.String)),
})

export type Host = Schema.Schema.Type<typeof HostSchema>

const FleetSchema = Schema.Struct({
  hosts: Schema.Array(HostSchema),
  queue: Schema.optionalKey(Schema.String),
  gates: Schema.optionalKey(Schema.Array(Schema.String)),
  branchPrefixes: Schema.optionalKey(Schema.Array(Schema.String)),
  relaySkip: Schema.optionalKey(Schema.Array(Schema.String)),
  maxTurns: Schema.optionalKey(Schema.Number),
})

export type Fleet = Schema.Schema.Type<typeof FleetSchema>

const namePattern = /^[a-z0-9][a-z0-9-]*$/

const invalid = (message: string, hint: string) => new FleetConfigInvalid({ message, hint })

const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

/** Cross-field rules the Schema cannot state: names are directory and session names, so they stay one safe token. */
const validate = (fleet: Fleet) =>
  Effect.gen(function* () {
    if (fleet.hosts.length === 0) {
      yield* Effect.fail(invalid('The fleet config names no hosts.', 'Add at least one host, or the cadence tools have nowhere to place work.'))
    }
    const seen: Array<string> = []
    for (const host of fleet.hosts) {
      if (!namePattern.test(host.name)) {
        yield* Effect.fail(
          invalid(
            `Host name "${host.name}" is not a lowercase token.`,
            'A host name is used as a directory and session name: lowercase letters, digits and dashes only.',
          ),
        )
      }
      if (seen.some(name => sameName(name, host.name))) {
        yield* Effect.fail(invalid(`Host "${host.name}" appears twice.`, 'Give each machine one entry; roles say what it may do.'))
      }
      seen.push(host.name)
      if (!Number.isSafeInteger(host.sessions) || host.sessions < 1) {
        yield* Effect.fail(
          invalid(`Host "${host.name}" allows ${host.sessions} sessions.`, 'A host needs a positive whole number of agent sessions; 0 means "do not use it".'),
        )
      }
      if (host.transport === 'ssh' && (host.target ?? '') === '') {
        yield* Effect.fail(invalid(`Host "${host.name}" is remote but names no ssh target.`, 'Add "target": "<user@host or ssh alias>" to that host.'))
      }
      for (const field of ['repo', 'worktrees', 'logs'] as const) {
        if (host[field].trim() === '') {
          yield* Effect.fail(invalid(`Host "${host.name}" has an empty ${field}.`, `Set "${field}" to a path on that machine.`))
        }
      }
    }
    if ((fleet.gates ?? []).length === 0) {
      yield* Effect.fail(
        invalid('The fleet config runs no gates.', 'Name the commands a land must pass on every host, cheapest first (for example "node --run typecheck").'),
      )
    }

    return fleet
  })

/** Decode the owner's JSON, then the rules that need more than one field. */
const decodeFleet = (text: string) =>
  Effect.gen(function* () {
    const fleet = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(FleetSchema), { onExcessProperty: 'error' })(text).pipe(
      Effect.mapError(error =>
        invalid(
          `The fleet config does not match its schema: ${String(error.message).split('\n')[0]}`,
          'Copy tooling/fleet-lead/fleet.example.json and keep every field it shows; unknown fields are refused on purpose.',
        ),
      ),
    )
    return yield* validate(fleet)
  })

/** One line per host, for `fleet-lead hosts`; the target is the owner's, never a default of this tool. */
const describeHost = (host: Host) =>
  [
    host.name,
    host.transport === 'ssh' ? `ssh ${host.target ?? ''}` : 'local',
    `${host.sessions} session${host.sessions === 1 ? '' : 's'}`,
    (host.roles ?? []).length > 0 ? (host.roles ?? []).join(',') : '-',
    host.repo,
  ].join('  ')

const findHost = (fleet: Fleet, name: string) => fleet.hosts.find(host => host.name === name)

const hostNames = (fleet: Fleet) => fleet.hosts.map(host => host.name)

const totalSessions = (fleet: Fleet) => fleet.hosts.reduce((sum, host) => sum + host.sessions, 0)

/** The config's one exit: decode, then the questions the CLI asks of it. */
export const FleetConfig = {
  decode: decodeFleet,
  describeHost,
  findHost,
  hostNames,
  totalSessions,
}
