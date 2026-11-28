import { assert, describe, it } from '@effect/vitest'
import {
  CallerSession,
  type CallerSessionShape,
  CurrentInvocation,
  type Invocation,
  makeKernel as makeBareKernel,
  OperationDenied,
  type Participant,
} from '@maocode/kernel'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { tuiPairOp } from '../src/contracts.ts'
import { Policies } from '../src/policy.ts'
import { makeTuiMcpPlugin } from '../src/plugin.ts'

/**
 * The terminal channel's authority: what it never carries, and the lease a person's own terminal opens. Refusals come
 * first — a decision, an agent, a narrowed credential, another connection — because the lease is only worth anything if
 * nothing else can hold it.
 */

const owner: Participant = { id: 'owner', kind: 'human' }
const person = (id = owner.id, onBehalfOf?: Participant): Invocation => ({
  participant: onBehalfOf === undefined ? { id, kind: 'human' } : { id, kind: 'human', onBehalfOf },
  scope: {},
  correlationId: `corr-${id}`,
})
const agent = (id = 'agent:default'): Invocation => ({ participant: { id, kind: 'agent' }, scope: {}, correlationId: `corr-${id}` })

/** A kernel with only this plugin: pairing needs nothing else. */
const makeKernel = (options: Parameters<typeof makeTuiMcpPlugin>[0] = {}) => makeBareKernel([makeTuiMcpPlugin(options)])

type Authority = { readonly owner: boolean; readonly participant: Participant; readonly scope: Record<string, string>; readonly grant: ReadonlySet<string> }

/** One authenticated transport connection: its identity is all a lease compares, never its authority. */
const connection = (grant: ReadonlySet<string>) => {
  const source = {}
  const id = {}
  const authority: Authority = { owner: true, participant: owner, scope: {}, grant }
  const session: CallerSessionShape = {
    source,
    connection: id,
    check: operation =>
      Effect.suspend(() =>
        authority.grant.has(operation)
          ? Effect.succeed({ owner: authority.owner, participant: authority.participant, scope: {}, grant: authority.grant })
          : Effect.fail(new OperationDenied({ operationId: operation, by: 'transport', reason: 'outside the current credential ceiling' })),
      ),
  }
  return session
}
const exact = (): ReadonlySet<string> => new Set([tuiPairOp.id])

const pair = (
  kernel: Effect.Success<ReturnType<typeof makeKernel>>,
  input: typeof tuiPairOp.input.Type,
  invocation: Invocation,
  session?: CallerSessionShape,
) => {
  const call = kernel.invoke(tuiPairOp, input).pipe(Effect.provideService(CurrentInvocation, invocation))
  return session === undefined ? call : call.pipe(Effect.provideService(CallerSession, session))
}

describe('what the terminal channel never carries', () => {
  const declared = new Set(['runs.approve', 'reviews.accept', 'agent.plan.approve', 'hooks.decide', 'compositions.approve'])

  it('refuses a decision whether the kernel declares it or its name decides', () => {
    for (const action of ['runs.approve', 'reviews.accept', 'agent.plan.approve', 'hooks.decide', 'compositions.approve'])
      assert.isTrue(Policies.decision({ action, approvals: declared }), `${action} decides a parked gate`)
    for (const action of ['runs.reject', 'reviews.reject', 'reviews.requestChanges', 'questions.answer'])
      assert.isTrue(Policies.decision({ action, approvals: new Set() }), `${action} is a consent decision`)
    assert.isTrue(Policies.consentDecisions.has('questions.answer'))
    // A terminal that declares a decision as one of its own actions smuggles nothing: the name decides.
    for (const action of ['tui.approve', 'tui.send', 'tui.reject', 'tui.deny', 'tui.answer', 'tui.submit', 'page.approval.approve'])
      assert.isTrue(Policies.decision({ action, approvals: new Set() }), `${action} must be refused by shape too`)
  })

  it('refuses its own control plane and lets every terminal action through', () => {
    for (const action of ['tui.pair', 'tui.tools', 'tui.call']) assert.isTrue(Policies.internal(action), `${action} is the channel's own control plane`)
    for (const action of ['tui.screen.open', 'tui.thread.select', 'tui.frame.read', 'tui.composer.type', 'tui.palette.run'])
      assert.isFalse(Policies.control({ action, approvals: new Set() }), `${action} is an action an agent may take`)
    assert.isTrue(Policies.control({ action: 'tui.tools', approvals: new Set() }), 'an indirect call never reaches the channel itself')
    assert.isTrue(Policies.control({ action: 'runs.approve', approvals: declared }), 'nor a decision')
  })
})

describe('tui.pair', () => {
  it.effect('refuses an agent: an agent asks to drive a terminal, it never becomes one', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel()
      const refused = yield* Effect.flip(pair(kernel, { _tag: 'Open' }, agent()))
      assert.include(refused.message, 'Only a person’s own terminal pairs')
      // The same for a person-shaped invocation that runs an agent's turn.
      const delegated = yield* Effect.flip(pair(kernel, { _tag: 'Open' }, person('agent:default', owner)))
      assert.include(delegated.message, 'Only a person’s own terminal pairs')
    }).pipe(Effect.scoped),
  )

  it.effect('refuses a connection that no longer grants the channel, and one that is not the authenticated principal', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel()
      const narrowed = yield* Effect.flip(pair(kernel, { _tag: 'Open' }, person(), connection(new Set(['page.call']))))
      assert.include(narrowed.message, 'no longer grants the terminal channel')
      const other = yield* Effect.flip(pair(kernel, { _tag: 'Open' }, person('someone-else'), connection(exact())))
      assert.include(other.message, 'not the principal authenticated on this session')
    }).pipe(Effect.scoped),
  )

  it.effect('pairs a person’s own terminal with a random id, and only that connection can revoke it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel()
      const mine = connection(exact())
      const opened = yield* pair(kernel, { _tag: 'Open' }, person(), mine)
      if (opened._tag !== 'Opened') return yield* Effect.die('fixture failed to pair')
      assert.match(opened.pairing, /^[a-f0-9-]{36}$/u, 'a random id, never a title, a pid, a tty or a port')
      assert.strictEqual(opened.participant, owner.id)

      const theirs = yield* Effect.flip(pair(kernel, { _tag: 'Close', pairing: opened.pairing }, person(), connection(exact())))
      assert.include(theirs.message, 'different terminal connection')
      const unknown = yield* Effect.flip(pair(kernel, { _tag: 'Close', pairing: crypto.randomUUID() }, person(), mine))
      assert.include(unknown.message, 'missing, revoked, expired')

      yield* pair(kernel, { _tag: 'Close', pairing: opened.pairing }, person(), mine)
      const revoked = yield* Effect.flip(pair(kernel, { _tag: 'Close', pairing: opened.pairing }, person(), mine))
      assert.include(revoked.message, 'missing, revoked, expired')
    }).pipe(Effect.scoped),
  )

  it.effect('ends after five minutes and on a new plugin generation', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel()
      const mine = connection(exact())
      const first = yield* pair(kernel, { _tag: 'Open' }, person(), mine)
      if (first._tag !== 'Opened') return yield* Effect.die('fixture failed to pair')
      yield* TestClock.adjust('5 minutes')
      const expired = yield* Effect.flip(pair(kernel, { _tag: 'Close', pairing: first.pairing }, person(), mine))
      assert.include(expired.message, 'expired')

      const second = yield* pair(kernel, { _tag: 'Open' }, person(), mine)
      if (second._tag !== 'Opened') return yield* Effect.die('fixture failed to pair again')
      assert.notStrictEqual(second.pairing, first.pairing, 'every pairing is its own random id')
      yield* kernel.refresh()
      const reloaded = yield* Effect.flip(pair(kernel, { _tag: 'Close', pairing: second.pairing }, person(), mine))
      assert.include(reloaded.message, 'earlier plugin generation')
    }).pipe(Effect.scoped),
  )

  it.effect('keeps a bounded number of terminals, and reopening on one connection replaces its own lease', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel()
      const mine = connection(exact())
      const first = yield* pair(kernel, { _tag: 'Open' }, person(), mine)
      const second = yield* pair(kernel, { _tag: 'Open' }, person(), mine)
      if (first._tag !== 'Opened' || second._tag !== 'Opened') return yield* Effect.die('fixture failed to pair')
      const old = yield* Effect.flip(pair(kernel, { _tag: 'Close', pairing: first.pairing }, person(), mine))
      assert.include(old.message, 'missing, revoked, expired', 'a second open on one connection drops the first lease')
    }).pipe(Effect.scoped),
  )

  it.effect('refuses when pairing is off for this installation', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel({ pairing: false })
      const refused = yield* Effect.flip(pair(kernel, { _tag: 'Open' }, person()))
      assert.include(refused.message, 'off for this installation')
      assert.include(refused.hint, 'plugins.builtin.tui.config.pairing')
    }).pipe(Effect.scoped),
  )
})
