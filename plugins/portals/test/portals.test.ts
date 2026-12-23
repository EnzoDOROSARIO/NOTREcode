import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type ApprovalIssuerShape, makeApprovalIssuer, withApproval } from '@notrecode/kernel/approval'
import { type InvokeError } from '@notrecode/kernel/errors'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare } from '@notrecode/members/contracts'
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
  portalsClose,
  portalsConnect,
  portalsExtend,
  portalsList,
  portalsOpen,
  portalsPlugin,
} from '../src/index.ts'

/** Alice owns the thread and the installation; Bob is a second participant. */
const alice = human('alice')
const bob = human('bob')

/** An agent acting for a person: the members policy follows the chain, so it holds that person's rights, never more. */
const agentFor = (id: string, holder: Invocation): Invocation => ({
  participant: { id, kind: 'agent', onBehalfOf: holder.participant },
  scope: {},
  correlationId: `corr-${id}`,
})

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'portals.db')
})

/** A real loopback listener on a free port, closed when the test scope closes. */
const listenerPort = Effect.map(makeNodeHttpServer({ port: 0, host: '127.0.0.1' }), server => Number(new URL(HttpServer.formatAddress(server.address)).port))

/** A port nothing listens on: bind one, read its number, close it again. */
const closedPort = Effect.scoped(listenerPort)

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))

const createOrg = (kernel: KernelShape) => kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice))

const grant = (kernel: KernelShape, who: Invocation, thread: string, rights: ReadonlyArray<'read' | 'queue' | 'manage'>) =>
  kernel.invoke(threadsShare, { thread, with: who.participant.id, rights: [...rights] }).pipe(withInvocation(alice))

interface OpenInput {
  readonly thread: string
  readonly port?: number
  readonly process?: string
  readonly portName?: string
  readonly title?: string
  readonly ttlSeconds?: number
}

const open = (kernel: KernelShape, who: Invocation, input: OpenInput) => kernel.invoke(portalsOpen, input).pipe(withInvocation(who))

const assertRefused = (error: PortalsError | InvokeError, reason: PortalRefusedReason) => {
  if (error._tag !== 'PortalRefused') throw new Error(`expected PortalRefused, got ${error._tag}`)
  assert.strictEqual(error.reason, reason)
  assert.isTrue(error.hint.length > 0, 'every refusal carries a recovery path')
  return error
}

/**
 * A refusal the members guard answers first, for a portal operation that names the thread: the plugin's own `forbidden`
 * when it decides, or the guard's `OperationDenied` for the same right. Both carry the recovery path a person reads.
 */
const assertForbidden = (error: PortalsError | InvokeError) => {
  assert.isTrue(error._tag === 'PortalRefused' || error._tag === 'OperationDenied', `expected a refusal, got ${error._tag}`)
  const hint = error._tag === 'PortalRefused' ? error.hint : error._tag === 'OperationDenied' ? (error.hint ?? '') : ''
  assert.isTrue(hint.length > 0, 'every refusal carries a recovery path')
  if (error._tag === 'PortalRefused') assert.strictEqual(error.reason, 'forbidden')
}

interface ScenarioOptions {
  readonly portals?: PortalsPluginOptions
  readonly members?: boolean
  readonly issuer?: ApprovalIssuerShape
}

const scenario = (title: string, body: (kernel: KernelShape) => Effect.Effect<void, unknown, Scope.Scope>, options: ScenarioOptions = {}) =>
  it.effect(title, () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* TestClock.setTime(1_000_000)
      yield* Effect.gen(function* () {
        const plugins =
          options.members === true
            ? [threadsPlugin, makeMembersPlugin({ owners: [alice.participant.id] }), portalsPlugin({ owner: alice.participant, ...options.portals })]
            : [threadsPlugin, portalsPlugin({ owner: alice.participant, ...options.portals })]
        const kernel = yield* makeKernelWithBus(plugins, options.issuer === undefined ? {} : { approvalIssuer: options.issuer })
        yield* body(kernel)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

describe('portals', () => {
  scenario('open probes the port and records a portal with the default 8 hour TTL', kernel =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* createThread(kernel)
      const portal = yield* open(kernel, alice, { thread: thread.id, port })
      assert.match(portal.id, /^ptl_[a-z2-7]{12}$/)
      assert.strictEqual(portal.thread, thread.id)
      assert.strictEqual(portal.owner, 'alice')
      assert.strictEqual(portal.port, port)
      assert.isNull(portal.process)
      assert.strictEqual(portal.status, 'open')
      assert.strictEqual(portal.createdAt, 1_000_000)
      assert.strictEqual(portal.expiresAt - portal.createdAt, 8 * 60 * 60 * 1_000, 'the default lifetime is 8 hours')
    }),
  )

  scenario('open refuses a port that is not listening', kernel =>
    Effect.gen(function* () {
      const thread = yield* createThread(kernel)
      const port = yield* closedPort
      const refused = yield* Effect.flip(open(kernel, alice, { thread: thread.id, port }))
      assert.include(assertRefused(refused, 'not-listening').message, `127.0.0.1:${port}`)
      assert.deepStrictEqual(yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(alice)), [])
    }),
  )

  scenario(
    'open refuses a reserved port: never notrecode’s own server',
    kernel =>
      Effect.gen(function* () {
        const thread = yield* createThread(kernel)
        const refused = yield* Effect.flip(open(kernel, alice, { thread: thread.id, port: 5_499 }))
        assert.include(assertRefused(refused, 'reserved').message, '5499')
      }),
    { portals: { reservedPorts: [5_499] } },
  )

  scenario('connect refuses an expired portal after its TTL', kernel =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* createThread(kernel)
      const portal = yield* open(kernel, alice, { thread: thread.id, port, ttlSeconds: 60 })
      assert.strictEqual((yield* kernel.invoke(portalsConnect, { id: portal.id }).pipe(withInvocation(alice))).port, port)
      yield* TestClock.adjust('61 seconds')
      const expired = yield* Effect.flip(kernel.invoke(portalsConnect, { id: portal.id }).pipe(withInvocation(alice)))
      assertRefused(expired, 'expired')
      const listed = yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(listed[0]?.status, 'expired', 'a read marks it expired, with no sweeper')
    }),
  )

  scenario('close needs the confirm literal and is idempotent afterwards', kernel =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* createThread(kernel)
      const portal = yield* open(kernel, alice, { thread: thread.id, port })
      const unconfirmed = yield* Effect.flip(kernel.invokeEncoded(portalsClose.id, { id: portal.id }))
      assert.strictEqual(unconfirmed._tag, 'InvalidInput')
      const closed = yield* kernel.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice))
      assert.strictEqual(closed.status, 'closed')
      assert.strictEqual((yield* kernel.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice))).closedAt, closed.closedAt)
      const refused = yield* Effect.flip(kernel.invoke(portalsConnect, { id: portal.id }).pipe(withInvocation(alice)))
      assertRefused(refused, 'closed')
    }),
  )

  scenario(
    'a participant without a grant on the thread is refused, before the port is even probed',
    kernel =>
      Effect.gen(function* () {
        yield* createOrg(kernel)
        const port = yield* listenerPort
        const thread = yield* createThread(kernel)
        yield* open(kernel, alice, { thread: thread.id, port })
        assertForbidden(yield* Effect.flip(open(kernel, bob, { thread: thread.id, port })))
      }),
    { members: true },
  )

  scenario('with members off, only the installation owner may open, everyone else is refused members-off', kernel =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* createThread(kernel)
      assert.strictEqual((yield* open(kernel, alice, { thread: thread.id, port })).port, port)
      const refused = yield* Effect.flip(open(kernel, bob, { thread: thread.id, port }))
      assertRefused(refused, 'members-off')
    }),
  )

  scenario(
    'a reader without the manage right sees no port or process in list',
    kernel =>
      Effect.gen(function* () {
        yield* createOrg(kernel)
        const port = yield* listenerPort
        const thread = yield* createThread(kernel)
        const portal = yield* open(kernel, alice, { thread: thread.id, port })
        yield* grant(kernel, bob, thread.id, ['read'])

        const bobView = yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(bob))
        const row = bobView[0]
        assert.isDefined(row)
        assert.isFalse('port' in (row ?? {}), 'a reader never learns the owner’s port')
        assert.isFalse('process' in (row ?? {}), 'a reader never learns the owner’s process name')
        assert.strictEqual(row?.id, portal.id)

        const aliceView = yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(alice))
        assert.strictEqual(aliceView[0]?.port, port, 'a manager sees the port')
      }),
    { members: true },
  )

  scenario('extend moves the expiry forward within maxTtl', kernel =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* createThread(kernel)
      const portal = yield* open(kernel, alice, { thread: thread.id, port, ttlSeconds: 60 })
      yield* TestClock.adjust('10 seconds')
      const extended = yield* kernel.invoke(portalsExtend, { portal: portal.id, ttlSeconds: 3_600 }).pipe(withInvocation(alice))
      assert.strictEqual(extended.expiresAt, 1_000_000 + 10_000 + 3_600_000)
      assert.strictEqual(extended.status, 'open')
      assert.strictEqual((yield* kernel.invoke(portalsConnect, { id: portal.id }).pipe(withInvocation(alice))).port, port)
    }),
  )

  const approvalIssuer = makeApprovalIssuer()
  scenario(
    'extend past maxTtl needs an approval and then reaches the requested lifetime',
    kernel =>
      Effect.gen(function* () {
        const port = yield* listenerPort
        const thread = yield* createThread(kernel)
        const portal = yield* open(kernel, alice, { thread: thread.id, port, ttlSeconds: 60 })
        const input = { portal: portal.id, ttlSeconds: 7_200 }
        const asked = yield* Effect.flip(kernel.invoke(portalsExtend, input).pipe(withInvocation(alice)))
        assert.strictEqual(asked._tag, 'ApprovalRequired')
        // Only a grant the kernel's own issuer minted admits the call, and it covers exactly this input.
        const approved = yield* kernel
          .invoke(portalsExtend, input)
          .pipe(withInvocation(alice), withApproval(approvalIssuer.issue({ operationId: portalsExtend.id, input, by: 'alice' })))
        assert.strictEqual(approved.expiresAt, 1_000_000 + 7_200_000)
        assert.strictEqual(approved.status, 'open')
      }),
    { portals: { maxTtlSeconds: 3_600 }, issuer: approvalIssuer },
  )

  scenario(
    'an agent acting for a manager opens a portal; an agent acting for a reader may not',
    kernel =>
      Effect.gen(function* () {
        yield* createOrg(kernel)
        const port = yield* listenerPort
        const thread = yield* createThread(kernel)
        yield* grant(kernel, bob, thread.id, ['read'])
        const alicesAgent = yield* open(kernel, agentFor('agent-alice', alice), { thread: thread.id, port })
        assert.strictEqual(alicesAgent.owner, 'agent-alice')
        assertForbidden(yield* Effect.flip(open(kernel, agentFor('agent-bob', bob), { thread: thread.id, port })))
      }),
    { members: true },
  )
})
