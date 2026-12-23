import { Schema } from 'effect'

/**
 * Work a host did without its worker. Test runs and landing gates reach a machine over ssh, which the coordinator never
 * sees: a host whose worker is down read as unused on a day it had been busy. A test run leaves one small file per host
 * beside the roster (`@notrecode/host/ssh-use-notes`); the landing queue's own history says the rest.
 */
export const SshUse = Schema.Struct({
  /** When the run was sent, or its gate settled. */
  at: Schema.Number,
  what: Schema.Literals(['tests', 'landing']),
})
export type SshUse = typeof SshUse.Type

/** One verdict of the landing queue, as far as this needs it. */
interface Gate {
  readonly at: string
  readonly lander: string | null
}

/** The latest use of one host, matched by its id or its display name like a pause is; null when nothing names it. */
const latest = (input: {
  readonly host: { readonly id: string; readonly name: string }
  readonly tests: ReadonlyArray<{ readonly host: string; readonly at: number }>
  readonly gates: ReadonlyArray<Gate>
}): SshUse | null => {
  const isHost = (name: string | null) => name !== null && name !== '' && (name === input.host.id || name === input.host.name)
  const uses: ReadonlyArray<SshUse> = [
    ...input.tests.filter(use => isHost(use.host)).map(use => ({ at: use.at, what: 'tests' as const })),
    // The queue's ledger writes local time as `2026-12-23 21:51:45`; a line it could not date says nothing.
    ...input.gates.flatMap(gate => {
      const at = Date.parse(gate.at.replace(' ', 'T'))
      return isHost(gate.lander) && Number.isFinite(at) ? [{ at, what: 'landing' as const }] : []
    }),
  ]
  return uses.reduce<SshUse | null>((newest, use) => (newest === null || use.at > newest.at ? use : newest), null)
}

/** `Used over ssh for tests`: the same words on the page and in the terminal, before the age each writes its own way. */
const words = (use: SshUse) => (use.what === 'tests' ? 'Used over ssh for tests' : 'Used over ssh for a landing')

export const SshUses = { latest, words }
