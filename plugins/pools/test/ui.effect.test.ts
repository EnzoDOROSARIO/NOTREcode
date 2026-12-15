import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import type { Lease, LedgerRow, Offer, Pool, Receipt } from '../src/contracts.ts'
import Island, { LoadPool, LoadPools, type PoolEntry, PoolsEvents, PoolsMessage, PoolsNoDeps, ReleaseLease, WithdrawOffer } from '../src/ui/pools.ts'
import { as, human, localInstallation } from './harness.ts'

/**
 * The Pools panel: the pools this installation is in, the capacity it offers (Withdraw, after a question), the leases
 * it holds (Release) and the ledger of who gave and took what, with the receipts behind the numbers.
 *
 * The scenes drive the component one press at a time and assert the one operation each press asks for; the contribution
 * test runs a real kernel, because a panel kind nobody lists draws nothing.
 */

/** One pool as `pools.list` answers it: the resource id is what every later call takes, also for a peer's pool. */
const pool = (over: Partial<Pool> = {}): Pool => ({
  id: 'team',
  resource: 'notre://z6MkCoordinator/pool/team',
  name: 'Team',
  coordinator: 'did:key:z6MkCoordinator',
  owner: 'alice',
  agent: 'did:key:z6MkCoordinator',
  policy: 'cheapest',
  reciprocity: null,
  maxLeaseMs: 3_600_000,
  createdAt: 1_767_225_600_000,
  ...over,
})

const team = pool()

/** A second pool, so selection is a move and not the only line on the panel. */
const lab = pool({ id: 'lab', resource: 'notre://z6MkCoordinator/pool/lab', name: 'Lab' })

/** The pool as `pools.list` draws it: its members and whether another installation coordinates it. */
const entry = (over: Partial<PoolEntry> = {}): PoolEntry => ({
  pool: team,
  members: [
    { pool: 'team', member: 'alice', installation: null, joinedAt: 1_767_225_600_000 },
    { pool: 'team', member: 'bob', installation: 'did:key:z6MkBob', joinedAt: 1_767_225_900_000 },
  ],
  remote: false,
  ...over,
})

/** One compute offer: what a member gives, at what price, and how many leases hold it now. */
const offer = (over: Partial<Offer> = {}): Offer => ({
  id: 'off_1',
  pool: 'team',
  owner: 'bob',
  installation: 'did:key:z6MkBob',
  capacity: { _tag: 'Compute', labels: ['local'], slots: 1 },
  concurrency: 1,
  price: 1,
  active: 0,
  state: 'open',
  warning: null,
  offeredAt: 1_767_225_700_000,
  ...over,
})

const compute = offer()

/** One lease: the grant the coordinator signed, with what the holder used of it so far. */
const lease = (over: Partial<Lease> = {}): Lease => ({
  id: 'lease_1',
  pool: 'team',
  resource: team.resource,
  offer: compute.id,
  holder: 'alice',
  issuedAt: 1_767_225_800_000,
  expiresAt: 1_767_226_200_000,
  limits: { units: 100, calls: 4 },
  used: { units: 12, calls: 1 },
  state: 'active',
  signature: null,
  ...over,
})

const held = lease()

/** Two members of one pool, one giving and one taking: the two ledger rows the panel draws. */
const gave: LedgerRow = { member: 'bob', given: 12, taken: 0, balance: 12, allowance: null }
const took: LedgerRow = { member: 'alice', given: 0, taken: 12, balance: -12, allowance: null }

/** The receipt behind the numbers: who used what, when, and how much. */
const receipt: Receipt = {
  id: 'rcp_1',
  pool: 'team',
  lease: held.id,
  offer: compute.id,
  giver: 'bob',
  taker: 'alice',
  resource: 'compute',
  measuredBy: 'fleet.run',
  measured: true,
  tokens: 0,
  costMicros: 0,
  slotMillis: 12,
  units: 12,
  at: 1_767_225_900_000,
  signer: 'did:key:z6MkBob',
  signature: 'c2lnbmF0dXJl',
  verified: true,
}

/**
 * The layout package's seam as a fixture: `ui.contributions` with no contribution of its own. Pools selects it by id
 * (`plugin.ts`), never through `@notrecode/docklayout/contracts`, so this is the kernel a pools-only installation runs.
 */
const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** A contribution entry as the shell reads it: a panel kind naming the island module it draws. */
const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  multiple: Schema.optionalKey(Schema.Boolean),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

const section = (name: 'offers' | 'leases' | 'ledger') => Locator.attr('data-pools-section', name)

const inSection = (name: 'offers' | 'leases' | 'ledger', locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(section(name), locator)

const loadedPools = (entries: ReadonlyArray<PoolEntry>) => PoolsMessage.LoadedPools({ entries: [...entries] })

const loadedPool = (over: Partial<{ offers: ReadonlyArray<Offer>; leases: ReadonlyArray<Lease>; rows: ReadonlyArray<LedgerRow> }> = {}) =>
  PoolsMessage.LoadedPool({
    offers: [...(over.offers ?? [compute])],
    leases: [...(over.leases ?? [held])],
    rows: [...(over.rows ?? [gave, took])],
    reciprocity: null,
    receipts: [receipt],
  })

/**
 * The panel with the reads its `init` and its first selection ask for already answered: one pool, its offers, its
 * leases and its ledger. Every scene starts settled, so it drives only the press it is about.
 */
const opened = () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(PoolsNoDeps, {})

    return s.resolve(LoadPools, loadedPools([entry(), entry({ pool: lab, remote: true })])).resolve(LoadPool, loadedPool())
  })

describe('Pools panel', () => {
  it.effect('the pools plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const kernel = yield* localInstallation({ plugins: [uiSeam] })
      const entries = yield* as(human('root'))(kernel.invoke(uiContributions, {}))
      const panels = entries.flatMap(raw => {
        const decoded = Schema.decodeUnknownOption(PanelKind)(raw)
        return decoded._tag === 'Some' && decoded.value.plugin === 'pools' ? [decoded.value] : []
      })
      assert.deepStrictEqual(
        panels.map(panel => [panel.id, panel.title, panel.multiple ?? false, panel.source._tag, panel.source.module]),
        // `multiple`: two Pools panels are two independent views, which the last scene below proves.
        [['pools', 'Pools', true, 'Island', '@notrecode/pools/ui/pools']],
      )
      // The contributed module is this package's own `./ui/pools` export: a mountable component and the island's events.
      assert.isDefined(Island.component)
      assert.strictEqual(Island.events, PoolsEvents)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('Pools on Effect UI', () => {
  it.effect('scene: one offer, one lease and two ledger rows draw three sections, each with the numbers it was given', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-pools-pool', 'team'))
        .toExist()
        .expect(Locator.attr('data-pools-section', 'offers'))
        .toHaveCount(1)
        .expect(Locator.attr('data-pools-section', 'leases'))
        .toHaveCount(1)
        .expect(Locator.attr('data-pools-section', 'ledger'))
        .toHaveCount(1)
        .expect(Locator.attr('data-pools-section', 'offers'))
        .toExist()
        // The offer: what it gives, how much of it is held now, its price and its state.
        .expect(inSection('offers', Locator.attr('data-offer', compute.id)))
        .toHaveText(/compute \[local\] · 0\/1 in use · price 1 · open/)
        // The lease: who holds it, and how much of its limit is spent.
        .expect(inSection('leases', Locator.attr('data-lease', held.id)))
        .toHaveText(/alice · 12\/100 units · 1\/4 calls · until /)
        // The ledger: the amounts as the pool recorded them, not the panel's arithmetic.
        .expect(inSection('ledger', Locator.attr('data-ledger-member', 'bob')))
        .toHaveText(/given 12 · taken 0 · balance 12/)
        .expect(inSection('ledger', Locator.attr('data-ledger-member', 'alice')))
        .toHaveText(/given 0 · taken 12 · balance -12/)
        // The receipt behind them: who used what, when, how much, and that its signer verified.
        .expect(inSection('ledger', Locator.attr('data-receipt', receipt.id)))
        .toHaveText(/bob → alice · 12 units · fleet.run · .* · verified/)
    }),
  )

  it.effect('scene: Withdraw asks first, and only the confirm press invokes pools.withdraw, once', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-withdraw-confirm', compute.id))
        .toBeAbsent()
        .click(inSection('offers', Locator.attr('data-offer-withdraw', compute.id)))
        // The first press asks: it invokes nothing, and the question names what leaves the pool.
        .expect(Locator.attr('data-withdraw-confirm', compute.id))
        .toHaveText(/Withdraw offer off_1\? No new lease picks it/)
        .expectNone()
        .click(Locator.attr('data-withdraw-confirm-yes', compute.id))
        .expectExact(WithdrawOffer.make({ pool: 'notre://z6MkCoordinator/pool/team', offer: compute.id }))
        .resolve(WithdrawOffer, PoolsMessage.Withdrawn({ offer: compute.id }))
        .expect(Locator.attr('id', 'pools-notice'))
        .toHaveText('Offer off_1 is withdrawn: no new lease picks it, and leases already holding it run until they end.')
        .expect(inSection('offers', Locator.attr('data-offer-state', 'withdrawn')))
        .toExist()
        .expect(Locator.attr('data-offer-withdraw', compute.id))
        .toBeAbsent()
        .expect(Locator.attr('data-withdraw-confirm-yes', compute.id))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a Withdraw the person cancels invokes nothing', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(inSection('offers', Locator.attr('data-offer-withdraw', compute.id)))
        .click(Locator.attr('data-withdraw-cancel', ''))
        .expect(Locator.attr('data-withdraw-confirm', compute.id))
        .toBeAbsent()
        .expectNone()
    }),
  )

  it.effect('scene: Release ends a lease the person holds, and the row keeps the record', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(inSection('leases', Locator.attr('data-lease-release', held.id)))
        .expectExact(ReleaseLease.make({ pool: 'notre://z6MkCoordinator/pool/team', lease: held.id }))
        .resolve(ReleaseLease, PoolsMessage.Released({ lease: held.id }))
        .expect(Locator.attr('id', 'pools-notice'))
        .toHaveText('Lease lease_1 released: its offer takes a new lease now.')
        .expect(inSection('leases', Locator.attr('data-lease-state', 'released')))
        .toExist()
        .expect(Locator.attr('data-lease-release', held.id))
        .toBeAbsent()
    }),
  )

  it.effect('scene: no pool says which command creates one, and claims nothing about offers or leases', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoolsNoDeps, {})
      s.resolve(LoadPools, loadedPools([]))
        .expect(Locator.attr('data-pools-empty', ''))
        .toHaveText(/You are in no pool.*Create one with `notre pools create <id>`/)
        .expect(Locator.attr('data-pools-section', 'offers'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read says why and draws no empty state that claims there is nothing', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      // A read the person asked for by switching pool, which answers a failure instead of a pool.
      const after = s
        .click(Locator.attr('data-pools-pool', 'team'))
        .resolve(LoadPool, PoolsMessage.Failed({ message: 'pools.ledger failed: the store is locked' }))
      after.expect(Locator.attr('id', 'pools-error')).toHaveAttribute('role', 'alert')
      after.expect(Locator.attr('id', 'pools-error')).toHaveText('pools.ledger failed: the store is locked')
      after.expect(Locator.attr('data-pools-empty', '')).toBeAbsent()
    }),
  )

  it.effect('scene: the panel reads the first pool as it opens, and names it pressed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PoolsNoDeps, {})
      s.resolve(LoadPools, loadedPools([entry(), entry({ pool: lab, remote: true })]))
        .expect(Locator.attr('data-pools-pool', 'team'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-pools-pool', 'lab'))
        .toHaveAttribute('aria-pressed', 'false')
        .expectExact(LoadPool.make({ pool: 'notre://z6MkCoordinator/pool/team' }))
        .resolve(LoadPool, loadedPool())
    }),
  )

  it.effect('scene: selecting another pool reads that pool, and the first panel keeps its own (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one
        .click(Locator.attr('data-pools-pool', 'lab'))
        .expectExact(LoadPool.make({ pool: 'notre://z6MkCoordinator/pool/lab' }))
        .resolve(LoadPool, loadedPool({ offers: [], leases: [], rows: [] }))
      one.expect(Locator.attr('data-pools-pool', 'lab')).toHaveAttribute('aria-pressed', 'true')
      // The pool it moved to offers nothing, which is the empty state of its own list.
      one.expect(Locator.attr('data-offers-empty', '')).toExist()
      two.expect(Locator.attr('data-pools-pool', 'team')).toHaveAttribute('aria-pressed', 'true')
      two.expect(Locator.attr('data-offers-empty', '')).toBeAbsent()
      two.expect(Locator.attr('data-offer', compute.id)).toExist()
    }),
  )
})
