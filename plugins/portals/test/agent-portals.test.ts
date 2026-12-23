import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type ApprovalIssuerShape, makeApprovalIssuer, withApproval } from '@notrecode/kernel/approval'
import { type InvokeError } from '@notrecode/kernel/errors'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate } from '@notrecode/members/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { HttpServer } from 'effect/http'
import { TestClock } from 'effect/testing'
import {
  type PortalsError,
  type PortalsPluginOptions,
  type PortalRefusedReason,
  portalsAudit,
  portalsExtend,
  portalsList,
  portalsOpen,
  portalsPlugin,
} from '../src/index.ts'

/**
 * A portal is opened and extended by the agent working in a thread, as its own tool: the operations `portals.open` and
 * `portals.extend` are the agent's tools, so the proof drives them as an agent of thread T, with T's rights and no
 * others. Parking is the portal's own guard (a lifetime past `portals.maxTtlSeconds` is a person's decision), and only
 * a grant the kernel's issuer minted for that exact call admits it (the format `approvals` uses, tools-core read only
 * here: this plugin does not depend on it).
 */

/** Alice owns the installation, the org and the thread; Bob is a second participant the thread was never shared with. */
const alice = human('alice')
const bob = human('bob')

/** An agent acting for a person, running in a thread: the members policy follows the chain, so it holds that person's rights. */
const agentFor = (id: string, holder: Invocation, thread?: string): Invocation => ({
  participant: { id, kind: 'agent', onBehalfOf: holder.participant },
  scope: thread === undefined ? {} : { thread },
  correlationId: `corr-${id}`,
})

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'portals.db')
})

/** The loopback dev server a portal carries: a real listener on a free port, closed when the test scope closes. */
const devServerPort = Effect.map(makeNodeHttpServer({ port: 0, host: '127.0.0.1' }), server => Number(new URL(HttpServer.formatAddress(server.address)).port))

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))

const createOrg = (kernel: KernelShape) => kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice))

const open = (kernel: KernelShape, who: Invocation, input: { readonly thread: string; readonly port?: number; readonly ttlSeconds?: number }) =>
  kernel.invoke(portalsOpen, input).pipe(withInvocation(who))

const extend = (kernel: KernelShape, who: Invocation, input: { readonly portal: string; readonly ttlSeconds: number }) =>
  kernel.invoke(portalsExtend, input).pipe(withInvocation(who))

const listFor = (kernel: KernelShape, who: Invocation, thread: string) => kernel.invoke(portalsList, { thread }).pipe(withInvocation(who))

/** Every refusal the guard answers with, for a portal operation: a `PortalRefused` or the members guard's own denial. */
const assertRefused = (error: PortalsError | InvokeError, reason: PortalRefusedReason) => {
  assert.isTrue(error._tag === 'PortalRefused' || error._tag === 'OperationDenied', `expected a refusal, got ${error._tag}`)
  const hint = error._tag === 'PortalRefused' ? error.hint : error._tag === 'OperationDenied' ? (error.hint ?? '') : ''
  assert.isTrue(hint.length > 0, 'every refusal carries a recovery path')
  if (error._tag === 'PortalRefused') assert.strictEqual(error.reason, reason)
  return error
}

interface ScenarioOptions {
  readonly portals?: PortalsPluginOptions
  readonly issuer?: ApprovalIssuerShape
}

/**
 * One installation: Alice owns it, an org holds the thread, and the portals plugin is enabled with a one-hour maximum,
 * so a lifetime past it is the case the guard parks.
 */
const scenario = (
  title: string,
  body: (kernel: KernelShape, thread: string, issuer: ApprovalIssuerShape) => Effect.Effect<void, unknown, Scope.Scope>,
  options: ScenarioOptions = {},
) =>
  it.effect(title, () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* TestClock.setTime(1_000_000)
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus(
          [
            threadsPlugin,
            makeMembersPlugin({ owners: [alice.participant.id] }),
            portalsPlugin({ owner: alice.participant, maxTtlSeconds: 3_600, defaultTtlSeconds: 600, ...options.portals }),
          ],
          options.issuer === undefined ? {} : { approvalIssuer: options.issuer },
        )
        yield* createOrg(kernel)
        const thread = yield* createThread(kernel)
        yield* body(kernel, thread.id, options.issuer ?? makeApprovalIssuer())
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

describe('portals opened by an agent', () => {
  scenario('an agent in the thread opens a portal through its tool and is recorded as its owner', (kernel, thread) =>
    Effect.gen(function* () {
      const port = yield* devServerPort
      const agent = agentFor('agent-alice', alice, thread)
      const portal = yield* open(kernel, agent, { thread, port })

      assert.strictEqual(portal.owner, 'agent-alice', 'the agent that opened it owns it, not the person it acts for')
      assert.strictEqual(portal.thread, thread)
      assert.strictEqual(portal.port, port)
      assert.strictEqual(portal.status, 'open')
      assert.strictEqual(portal.expiresAt, 1_000_000 + 600_000, 'the configured default lifetime applies to an agent’s portal')

      const audit = yield* kernel.invoke(portalsAudit, { thread }).pipe(withInvocation(alice))
      const opened = audit.filter(event => event.kind === 'opened')
      assert.strictEqual(opened.length, 1)
      assert.strictEqual(opened[0]?.participant, 'agent-alice', 'the audit names the agent that opened it')
    }),
  )

  scenario('an agent the thread was never shared with is refused, and no portal of it exists afterwards', (kernel, thread) =>
    Effect.gen(function* () {
      const port = yield* devServerPort
      const outsider = agentFor('agent-bob', bob, thread)

      assertRefused(yield* Effect.flip(open(kernel, outsider, { thread, port })), 'forbidden')
      assert.deepStrictEqual(yield* listFor(kernel, alice, thread), [], 'a refused call leaves no portal behind')

      // Extending someone else's portal is the same decision: the thread's readers manage it, nobody else.
      const portal = yield* open(kernel, agentFor('agent-alice', alice, thread), { thread, port })
      assertRefused(yield* Effect.flip(extend(kernel, outsider, { portal: portal.id, ttlSeconds: 600 })), 'forbidden')
      const unchanged = yield* listFor(kernel, alice, thread)
      assert.strictEqual(unchanged[0]?.expiresAt, 1_000_000 + 600_000, 'a refused extension moves nothing')
    }),
  )

  scenario(
    'extending within the maximum runs at once; past it the tool parks until a person approves exactly that call',
    (kernel, thread, issuer) =>
      Effect.gen(function* () {
        const port = yield* devServerPort
        const agent = agentFor('agent-alice', alice, thread)
        const portal = yield* open(kernel, agent, { thread, port })

        const within = yield* extend(kernel, agent, { portal: portal.id, ttlSeconds: 3_600 })
        assert.strictEqual(within.expiresAt, 1_000_000 + 3_600_000, 'a lifetime up to the configured maximum needs nobody')

        const input = { portal: portal.id, ttlSeconds: 7_200 }
        const asked = yield* Effect.flip(extend(kernel, agent, input))
        assert.strictEqual(asked._tag, 'ApprovalRequired')
        if (asked._tag !== 'ApprovalRequired') return
        assert.include(asked.reason, 'portals.maxTtlSeconds', 'the park names the setting that bounds it')
        assert.isTrue((asked.hint ?? '').length > 0, 'a park carries the path that unparks it')
        assert.strictEqual((yield* listFor(kernel, alice, thread))[0]?.expiresAt, 1_000_000 + 3_600_000, 'a parked call changes nothing')

        // Only a grant the kernel's own issuer minted, and only for this exact input, admits the call.
        const approved = yield* extend(kernel, agent, input).pipe(withApproval(issuer.issue({ operationId: portalsExtend.id, input, by: 'alice' })))
        assert.strictEqual(approved.expiresAt, 1_000_000 + 7_200_000, 'the person’s approval admits the longer lifetime')
        assert.strictEqual(approved.owner, 'agent-alice', 'the call keeps the agent as its caller')

        // A grant covers one call: a longer lifetime than the person approved parks again.
        const wider = { portal: portal.id, ttlSeconds: 10_800 }
        const again = yield* Effect.flip(extend(kernel, agent, wider).pipe(withApproval(issuer.issue({ operationId: portalsExtend.id, input, by: 'alice' }))))
        assert.strictEqual(again._tag, 'ApprovalRequired', 'an approval is never a blank cheque')
      }),
    { issuer: makeApprovalIssuer() },
  )

  scenario('the configured maximum caps what an agent may open: past it the call is refused, not parked', (kernel, thread) =>
    Effect.gen(function* () {
      const port = yield* devServerPort
      const refused = yield* Effect.flip(open(kernel, agentFor('agent-alice', alice, thread), { thread, port, ttlSeconds: 7_200 }))
      assertRefused(refused, 'invalid')
      assert.include(refused._tag === 'PortalRefused' ? refused.message : '', 'portals.maxTtlSeconds')
      assert.deepStrictEqual(yield* listFor(kernel, alice, thread), [], 'an over-maximum open opens nothing')
    }),
  )
})
