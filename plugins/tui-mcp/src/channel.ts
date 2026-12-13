import { CallerSession, type CallerSessionShape, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Deferred, Effect, Schema } from 'effect'
import type { TuiAnswer, TuiCallOp, TuiDispatch, TuiPairOp, TuiToolsOp } from './contracts.ts'
import { TuiUnavailable, tuiCallOp, tuiPairOp, tuiToolsOp } from './contracts.ts'
import { Policies } from './policy.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * One lease per running terminal. A terminal pairs on the connection that runs it (`notre tui` in-process, or a TUI
 * connected to a server), gets a random id and five minutes to live, and only that exact connection can poll or revoke
 * it. The lease is stamped with the kernel generation it was opened in, so a plugin reload ends it, and every call
 * re-checks the live session: a credential that narrowed, a different person or a dropped connection is refused, never
 * renewed. `tui.tools` and `tui.call` reach the paired terminal from *another* session with the same principal and grant,
 * which is how a CLI or an agent outside the terminal asks it to look at or change what it shows.
 */

const ttlMillis = 5 * 60_000
const maxTerminals = 8

const hint =
  'Run `notre tui` (or `notre tui --url <server>` for one on a server) and use the pairing id its status line shows. A terminal pairs only while it runs.'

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

const sameGrant = (left: Checked['grant'], right: Checked['grant']) =>
  left === undefined || right === undefined ? left === right : left.size === right.size && [...left].every(id => right.has(id))

/** The same caller: principal, scope, owner flag and grant — the caller × terminal intersection. */
const sameAuthority = (left: Checked, right: Checked): boolean =>
  left.owner === right.owner && sameParticipant(left.participant, right.participant) && sameScope(left.scope, right.scope) && sameGrant(left.grant, right.grant)

interface Caller {
  readonly session: CallerSessionShape | undefined
  readonly authority: Checked
}

interface Pending {
  readonly ticket: string
  readonly dispatch: TuiDispatch
  readonly gate: Deferred.Deferred<TuiAnswer, TuiUnavailable>
  claimed: boolean
}

/** A paired terminal: what it is, how long it lives, and the connection that alone may poll or revoke it. */
interface Terminal {
  readonly id: string
  readonly participant: string
  readonly generation: number
  readonly expiresAt: number
  readonly session: CallerSessionShape | undefined
  readonly authority: Checked
  signal: Deferred.Deferred<void>
  pending: Pending | undefined
}

/**
 * The person at this terminal. A live authenticated session is checked for every call; the terminal's own process
 * (`notre tui`, `sdk.localConnection`) has no transport to authenticate against, so its invocation is the authority, and an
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
    if (!sameParticipant(invocation.participant, authority.participant) || !sameScope(invocation.scope, authority.scope))
      return yield* unavailable('The caller is not the principal authenticated on this session.')

    return { session, authority }
  })

/** The person's own terminal: a human principal, never an agent speaking for one. */
const openable = (who: Caller) =>
  who.authority.participant.kind === 'human' && who.authority.participant.onBehalfOf === undefined
    ? Effect.void
    : Effect.fail(unavailable('Only a person’s own terminal pairs: an agent cannot open one, or keep it open.'))

/** The same connection: the very session object, or the same transport source and connection when a transport has both. */
const sameConnection = (terminal: Terminal, who: Caller): boolean => {
  const left = terminal.session
  const right = who.session
  if (left === undefined || right === undefined) return left === right
  return left === right || (left.source === right.source && left.connection === right.connection)
}

/** The operations the current generation declares as decisions (the kernel's `approval` flag). */
const approvals = Effect.gen(function* () {
  const kernel = yield* Kernel
  const operations = yield* kernel.operations

  return new Set(operations.filter(operation => operation.approval === true).map(operation => operation.id))
})

const checkCall = Schema.decodeUnknownEffect(Schema.Struct({ action: Schema.String, input: Schema.optionalKey(Schema.Json) }))

export const makeTuiChannel = () => {
  const terminals = new Map<string, Terminal>()

  /** The lease `id` names: the exact id, or the prefix the status line shows while exactly one lease carries it. */
  const resolve = (id: string): ReadonlyArray<Terminal> => {
    const exact = terminals.get(id)
    if (exact !== undefined) return [exact]
    return [...terminals.values()].filter(terminal => terminal.id.startsWith(id))
  }

  /** The lease `id`, or the reason there is none: revoked, expired, from an earlier generation, or another connection's. */
  const lookup = (id: string): Effect.Effect<Terminal, TuiUnavailable, Kernel> =>
    Effect.gen(function* () {
      const matches = resolve(id)
      const now = yield* Clock.currentTimeMillis
      const kernel = yield* Kernel
      const generation = yield* kernel.generation
      if (matches.length !== 1)
        return yield* unavailable(
          'This terminal pairing is missing, revoked, expired, from an earlier plugin generation, or names more than one running terminal.',
        )
      const terminal = matches[0]
      if (terminal === undefined || terminal.expiresAt <= now || terminal.generation !== generation.id || terminals.get(terminal.id) !== terminal)
        return yield* unavailable('This terminal pairing is missing, revoked, expired or from an earlier plugin generation.')

      return terminal
    })

  /** Re-checks the caller, the lease and the caller's grant after a terminal answered: nothing is trusted mid-flight. */
  const checked = (options: { readonly terminal: Terminal; readonly who: Caller; readonly channel: string }) =>
    Effect.gen(function* () {
      const current = yield* caller(options.channel)
      if (!sameAuthority(options.terminal.authority, current.authority))
        return yield* unavailable('The caller and the terminal do not have the same current principal and grant.')
      yield* lookup(options.terminal.id)
    })

  /** Hands one request to the paired terminal and waits for its answer. */
  const send = (options: { readonly terminal: Terminal; readonly dispatch: TuiDispatch }) =>
    Effect.gen(function* () {
      const terminal = options.terminal
      if (terminal.pending !== undefined) return yield* unavailable('The paired terminal already has a call in flight. Retry when it finishes.')
      const pending: Pending = {
        ticket: WallClock.randomId(),
        dispatch: options.dispatch,
        gate: yield* Deferred.make<TuiAnswer, TuiUnavailable>(),
        claimed: false,
      }
      terminal.pending = pending
      yield* Deferred.succeed(terminal.signal, undefined)
      return yield* Deferred.await(pending.gate).pipe(
        Effect.timeout('10 seconds'),
        Effect.catchTag('TimeoutError', () => unavailable('The paired terminal did not answer in time. Check that it is still running.')),
        Effect.ensuring(
          Effect.sync(() => {
            if (terminal.pending === pending) terminal.pending = undefined
          }),
        ),
      )
    })

  const pair = (input: TuiPairOp['input']['Type']): Effect.Effect<TuiPairOp['output']['Type'], TuiUnavailable, Kernel> =>
    Effect.gen(function* () {
      const who = yield* caller(tuiPairOp.id)
      if (input._tag === 'Open') {
        yield* openable(who)
        const kernel = yield* Kernel
        const generation = yield* kernel.generation
        const now = yield* Clock.currentTimeMillis
        for (const [id, terminal] of terminals) {
          if (terminal.generation !== generation.id || terminal.expiresAt <= now || sameConnection(terminal, who)) terminals.delete(id)
        }
        if (terminals.size >= maxTerminals) return yield* unavailable('Too many paired terminals. Revoke one of them, or wait for it to expire.')
        const id = WallClock.randomId()
        terminals.set(id, {
          id,
          participant: who.authority.participant.id,
          generation: generation.id,
          expiresAt: now + ttlMillis,
          session: who.session,
          authority: who.authority,
          signal: yield* Deferred.make<void>(),
          pending: undefined,
        })
        return { _tag: 'Opened', pairing: id, expiresAt: now + ttlMillis, participant: who.authority.participant.id }
      }
      const terminal = yield* lookup(input.pairing)
      if (!sameConnection(terminal, who)) return yield* unavailable('That pairing belongs to a different terminal connection.')
      if (input._tag === 'Close') {
        terminals.delete(terminal.id)
        yield* Deferred.succeed(terminal.signal, undefined)
        if (terminal.pending !== undefined) yield* Deferred.fail(terminal.pending.gate, unavailable('The person revoked the terminal pairing.'))
        return { _tag: 'Done' }
      }
      if (input._tag === 'Poll') {
        if (terminal.pending === undefined) {
          const signal = yield* Deferred.make<void>()
          if (terminal.pending === undefined) {
            terminal.signal = signal
            // Nothing asked within the window is the idle path, not an error to report.
            yield* Deferred.await(signal).pipe(Effect.timeoutOption('12 seconds'))
          }
        }
        yield* lookup(terminal.id)
        return terminal.pending === undefined || terminal.pending.claimed ? { _tag: 'Idle' } : { _tag: 'Offered', ticket: terminal.pending.ticket }
      }
      const pending = terminal.pending
      if (pending === undefined || pending.ticket !== input.ticket)
        return yield* unavailable('The request ticket is missing, expired or belongs to another terminal.')
      yield* lookup(terminal.id)
      if (terminal.pending !== pending) return yield* unavailable('The caller cancelled this request.')
      if (input._tag === 'Claim') {
        if (pending.claimed) return yield* unavailable('This request ticket was already claimed.')
        pending.claimed = true
        return { _tag: 'Claimed', dispatch: pending.dispatch }
      }
      if (!pending.claimed || !(yield* Deferred.succeed(pending.gate, input.answer)))
        return yield* unavailable('This request ticket cannot be completed twice or without claiming it.')

      return { _tag: 'Done' }
    })

  const tools = (input: TuiToolsOp['input']['Type']): Effect.Effect<TuiToolsOp['output']['Type'], TuiUnavailable, Kernel> =>
    Effect.gen(function* () {
      const who = yield* caller(tuiToolsOp.id)
      const terminal = yield* lookup(input.pairing)
      yield* checked({ terminal, who, channel: tuiToolsOp.id })
      const answer = yield* send({ terminal, dispatch: { _tag: 'List' } })
      yield* checked({ terminal, who, channel: tuiToolsOp.id })
      if (answer._tag !== 'Listed') return yield* unavailable('The paired terminal did not provide an action list.')
      const declared = yield* approvals

      const offered = answer.tools.filter(tool => !Policies.control({ action: tool.name, approvals: declared }))
      return { terminal: { pairing: terminal.id, participant: terminal.participant }, tools: offered }
    })

  const call = (input: TuiCallOp['input']['Type']): Effect.Effect<TuiCallOp['output']['Type'], TuiUnavailable, Kernel> =>
    Effect.gen(function* () {
      const who = yield* caller(tuiCallOp.id)
      const terminal = yield* lookup(input.pairing)
      yield* checked({ terminal, who, channel: tuiCallOp.id })
      const declared = yield* approvals
      if (Policies.decision({ action: input.action, approvals: declared }))
        return yield* unavailable('A person must decide what happens in their terminal: approve, reject, send, interrupt and quit are refused here.')
      if (Policies.internal(input.action)) return yield* unavailable('This channel cannot call its own control plane.')
      const target = yield* checkCall({ action: input.action, input: input.input ?? {} }).pipe(
        Effect.mapError(() => unavailable('tui.call needs the action name and its JSON input.')),
      )
      const offered = yield* send({ terminal, dispatch: { _tag: 'Call', action: target.action, input: target.input ?? {} } })
      yield* checked({ terminal, who, channel: tuiCallOp.id })
      if (offered._tag === 'Refused') return yield* unavailable(offered.message)
      if (offered._tag !== 'Called') return yield* unavailable('The paired terminal did not complete the action.')
      if (offered.text.length > 65_536) return yield* unavailable('The action output exceeds the terminal channel’s response limit.')

      const answered = {
        terminal: { pairing: terminal.id, participant: terminal.participant },
        action: target.action,
        text: offered.text,
      }
      return offered.structuredContent === undefined ? answered : { ...answered, structuredContent: offered.structuredContent }
    })

  return { pair, tools, call }
}
