import { CallerSession, type CallerSessionShape, CurrentInvocation, Kernel } from '@maocode/kernel'
import { Clock, Effect } from 'effect'
import { type TuiPairOp, TuiUnavailable, tuiPairOp } from './contracts.ts'

/**
 * One lease per running terminal. A terminal pairs on the connection that runs it (`mao tui` in-process, or a TUI
 * connected to a server), gets a random id and five minutes to live, and only that exact connection can revoke it. The
 * lease is stamped with the kernel generation it was opened in, so a plugin reload ends it, and every read compares the
 * live session again: a credential that narrowed, a different person or a dropped connection is refused, never renewed.
 */

const ttlMillis = 5 * 60_000
const maxTerminals = 8

const hint =
  'Run `mao tui` (or `mao tui --url <server>` for one on a server) and use the pairing id its status line shows. A terminal pairs only while it runs.'

const unavailable = (message: string) => new TuiUnavailable({ message, hint })

/** What an authenticated transport says about a caller now: the kernel refuses the call before this shape is stale. */
type Checked = Effect.Success<ReturnType<CallerSessionShape['check']>>

const sameScope = (left: Checked['scope'], right: Checked['scope']) =>
  Object.entries(left).length === Object.entries(right).length &&
  Object.entries(left).every(([key, value]) => Object.entries(right).some(([other, id]) => other === key && id === value))

const sameParticipant = (left: Checked['participant'] | undefined, right: Checked['participant'] | undefined): boolean => {
  if (left === undefined || right === undefined) return left === right
  return left.id === right.id && left.kind === right.kind && left.installation === right.installation && sameParticipant(left.onBehalfOf, right.onBehalfOf)
}

interface Caller {
  readonly session: CallerSessionShape | undefined
  readonly authority: Checked
}

/** A paired terminal: what it is, how long it lives, and the connection that alone may revoke it. */
interface Terminal {
  readonly id: string
  readonly participant: string
  readonly generation: number
  readonly expiresAt: number
  readonly session: CallerSessionShape | undefined
}

/**
 * The person at this terminal. A live authenticated session is checked for every call; the terminal's own process
 * (`mao tui`, `sdk.localConnection`) has no transport to authenticate against, so its invocation is the authority, and an
 * agent participant is refused either way: an agent asks to drive a terminal, it never becomes one.
 */
const caller = (operation: string): Effect.Effect<Caller, TuiUnavailable> =>
  Effect.gen(function* () {
    const session = yield* CallerSession
    const invocation = yield* CurrentInvocation
    const person = invocation.participant.kind === 'human' && invocation.participant.onBehalfOf === undefined
    if (session === undefined) {
      if (!person) return yield* unavailable('Only a person’s own terminal pairs: an agent cannot open one, or keep it open.')
      return { session: undefined, authority: { participant: invocation.participant, scope: invocation.scope, owner: true, grant: undefined } }
    }
    const authority = yield* session
      .check(operation)
      .pipe(Effect.mapError(() => unavailable('This connection no longer grants the terminal channel. Reconnect and pair again.')))
    if (authority.participant.kind !== 'human' || authority.participant.onBehalfOf !== undefined)
      return yield* unavailable('Only a person’s own terminal pairs: an agent cannot open one, or keep it open.')
    if (!sameParticipant(invocation.participant, authority.participant) || !sameScope(invocation.scope, authority.scope))
      return yield* unavailable('The caller is not the principal authenticated on this session.')
    return { session, authority }
  })

/** The same connection: the very session object, or the same transport source and connection when a transport has both. */
const sameConnection = (terminal: Terminal, who: Caller): boolean => {
  const left = terminal.session
  const right = who.session
  if (left === undefined || right === undefined) return left === right
  return left === right || (left.source === right.source && left.connection === right.connection)
}

export const makeTuiChannel = () => {
  const terminals = new Map<string, Terminal>()

  /** The lease `id`, or the reason there is none: revoked, expired, from an earlier generation, or another connection's. */
  const lookup = (id: string): Effect.Effect<Terminal, TuiUnavailable, Kernel> =>
    Effect.gen(function* () {
      const terminal = terminals.get(id)
      const now = yield* Clock.currentTimeMillis
      const kernel = yield* Kernel
      const generation = yield* kernel.generation
      if (terminal === undefined || terminal.expiresAt <= now || terminal.generation !== generation.id || terminals.get(id) !== terminal)
        return yield* unavailable('This terminal pairing is missing, revoked, expired or from an earlier plugin generation.')
      return terminal
    })

  const pair = (input: TuiPairOp['input']['Type']): Effect.Effect<TuiPairOp['output']['Type'], TuiUnavailable, Kernel> =>
    Effect.gen(function* () {
      const who = yield* caller(tuiPairOp.id)
      if (input._tag === 'Open') {
        const kernel = yield* Kernel
        const generation = yield* kernel.generation
        const now = yield* Clock.currentTimeMillis
        for (const [id, terminal] of terminals) {
          if (terminal.generation !== generation.id || terminal.expiresAt <= now || sameConnection(terminal, who)) terminals.delete(id)
        }
        if (terminals.size >= maxTerminals) return yield* unavailable('Too many paired terminals. Revoke one of them, or wait for it to expire.')
        const id = crypto.randomUUID()
        const expiresAt = now + ttlMillis
        terminals.set(id, { id, participant: who.authority.participant.id, generation: generation.id, expiresAt, session: who.session })
        return { _tag: 'Opened', pairing: id, expiresAt, participant: who.authority.participant.id }
      }
      const terminal = yield* lookup(input.pairing)
      if (!sameConnection(terminal, who)) return yield* unavailable('That pairing belongs to a different terminal connection.')
      terminals.delete(terminal.id)
      return { _tag: 'Done' }
    })

  return { pair }
}
