import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Option, type Path, Ref, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { type ConsumerPorts, makeLandingConsumer } from '../src/landing-consumer.ts'
import { LedgerFormat, makeLandingLedger } from '../src/landing-ledger.ts'
import { makeSharedLandingLedger, SharedMarkers } from '../src/landing-ledger-shared.ts'
import { openLandingLedger, shareQueue, unshareQueue } from '../src/landing-shared-queue.ts'
import { type LandingStore, LandingStoreUnavailable } from '../src/landing-store.ts'
import { makeLocalLandingStore } from '../src/landing-store-local.ts'

/**
 * One landing queue for several hosts (plans/work/shared-landing-store.md S5): each host keeps its own copy of the
 * ledger, gates the lines its claim was granted, and pushes only in its turn. Two queue folders on one `file://` store
 * stand for two hosts; the store is the real local one.
 */
const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const leaseMillis = 60_000
type SelfUpdate = Option.Option.Value<Parameters<typeof makeLandingConsumer>[0]['selfUpdate']>
// Two live consumers share one store folder: they wait for its lock instead of giving up on it.

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shared-queue-' })
  const folder = `${root}/store`
  yield* fs.makeDirectory(folder)
  const store = yield* makeLocalLandingStore({ directory: folder, lockRetryMillis: 1, lockTries: 500, lockStaleMillis: 3_600_000 })
  const place = (name: string) => ({
    conf: `${root}/${name}/landq.conf`,
    directory: `${root}/${name}`,
    landers: [name],
    sharedStore: Option.some({ url: `file://${folder}`, tokenFile: Option.none<string>() }),
  })
  const ledgerOn = (name: string, through: LandingStore = store) =>
    makeSharedLandingLedger({
      directory: `${root}/${name}`,
      store: through,
      landers: [name],
      syncMillis: 0,
      leaseMillis,
      renewMillis: leaseMillis * 10,
      retryMillis: 0,
      lockRetryMillis: 1,
      lockTries: 500,
      lockStaleMillis: 3_600_000,
    })
  /** A host whose empty queue joined the store. */
  const host = Effect.fnUntraced(function* (name: string) {
    yield* fs.makeDirectory(`${root}/${name}`)
    yield* shareQueue(place(name), { replace: false, by: 'me' })

    return yield* ledgerOn(name)
  })
  const text = (name: string) => fs.readFileString(`${root}/${name}/ledger.tsv`)
  const states = (name: string) =>
    Effect.map(text(name), found => LedgerFormat.latest(LedgerFormat.rows(found)).map(row => `${String(row.seq)} ${row.branch} ${row.state}`))

  return { fs, root, store, place, ledgerOn, host, text, states }
})

const line = (seq: number, branch: string) => ({ seq, branch })
const mine = Effect.succeed(true)

describe('one landing queue for several hosts', () => {
  // Planted fault: a store that starts its numbers at 1 again gives seq 1 to a second branch.
  it.effect('share moves the waiting lines and the next number, and a second host joins the same queue', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.fs.makeDirectory(`${t.root}/m1`)
        const before = yield* makeLandingLedger({ directory: `${t.root}/m1` })
        for (const branch of ['a', 'b', 'c']) yield* before.enqueue(branch, 'me')
        yield* before.append(1, 'a', 'pushed', 'abc')
        const moved = yield* shareQueue(t.place('m1'), { replace: false, by: 'me' })
        assert.deepStrictEqual(moved, { _tag: 'Moved', lines: 2, nextSeq: 4 })
        assert.deepStrictEqual(yield* shareQueue(t.place('m1'), { replace: false, by: 'me' }), { _tag: 'AlreadyShared' })

        const cachy = yield* t.host('cachy')
        const added = yield* cachy.enqueue('d', 'me')
        assert.deepStrictEqual(added, { _tag: 'Queued', seq: 4, branch: 'd' })
        const m1 = yield* t.ledgerOn('m1')
        assert.deepStrictEqual(
          (yield* m1.latest).map(row => `${String(row.seq)} ${row.branch} ${row.state}`),
          ['1 a pushed', '2 b queued', '3 c queued', '4 d queued'],
          'this host kept its history and sees the other host’s line',
        )
      }),
    ),
  )

  it.effect('a queue whose lines are all done still hands its next number on', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.fs.makeDirectory(`${t.root}/m1`)
        const before = yield* makeLandingLedger({ directory: `${t.root}/m1` })
        yield* before.enqueue('a', 'me')
        yield* before.append(1, 'a', 'pushed', 'abc')
        yield* shareQueue(t.place('m1'), { replace: false, by: 'me' })
        const m1 = yield* t.ledgerOn('m1')
        assert.strictEqual((yield* m1.enqueue('b', 'me')).seq, 2)
      }),
    ),
  )

  // Planted fault: a `turn` that always answers `granted` lets both hosts push at once.
  it.effect('two hosts gate side by side, one pushes at a time, and both ledgers read both verdicts', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        const cachy = yield* t.host('cachy')
        yield* m1.enqueue('a', 'me')
        yield* m1.enqueue('b', 'me')
        assert.deepStrictEqual(yield* m1.leases.claim([line(1, 'a')], 'm1'), [line(1, 'a')])
        assert.deepStrictEqual(yield* cachy.leases.claim([line(1, 'a'), line(2, 'b')], 'cachy'), [line(2, 'b')], 'the line m1 gates is not granted twice')
        assert.deepStrictEqual(yield* cachy.leases.elsewhere, [line(1, 'a')])

        const gateOf = (ledger: typeof m1, seq: number, branch: string, inside: Effect.Effect<void>) =>
          ledger.leases.during({
            lane: 1,
            lines: [line(seq, branch)],
            mine,
            gate: Effect.andThen(inside, ledger.append(seq, branch, 'pushed', `sha-${branch}`)).pipe(Effect.orDie, Effect.asVoid),
          })
        yield* gateOf(
          m1,
          1,
          'a',
          Effect.gen(function* () {
            assert.strictEqual(yield* m1.leases.turn(1).take, 'granted')
            yield* gateOf(
              cachy,
              2,
              'b',
              Effect.gen(function* () {
                assert.strictEqual(yield* cachy.leases.turn(1).take, 'waiting', 'm1 pushes now')
                yield* m1.leases.turn(1).give
                assert.strictEqual(yield* cachy.leases.turn(1).take, 'granted')
                yield* cachy.leases.turn(1).give
              }),
            )
          }),
        )
        yield* m1.sync
        yield* cachy.sync
        assert.deepStrictEqual(yield* t.states('m1'), ['1 a pushed', '2 b pushed'])
        assert.deepStrictEqual(yield* t.states('cachy'), ['1 a pushed', '2 b pushed'])
        assert.strictEqual((yield* t.store.snapshot).leases.length, 0)
      }),
    ),
  )

  // Planted fault: without the `ensuring` around the gate the line stays running until the lease expires.
  it.effect('a gate that ends with no verdict gives its line back at once, unless another consumer took it over', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        yield* m1.leases.claim([line(1, 'a')], 'm1')
        yield* m1.leases.during({ lane: 1, lines: [line(1, 'a')], gate: Effect.void, mine: Effect.succeed(false) })
        assert.strictEqual((yield* t.store.snapshot).leases.length, 1, 'its new owner still gates it')

        const successor = yield* t.ledgerOn('m1')
        assert.deepStrictEqual(yield* successor.leases.recover, [1])
        yield* successor.leases.during({ lane: 1, lines: [line(1, 'a')], gate: Effect.void, mine })
        assert.strictEqual((yield* t.store.snapshot).leases.length, 0)
        assert.deepStrictEqual(yield* t.states('m1'), ['1 a queued'])
      }),
    ),
  )

  // Planted fault: answering `Withdrawn` here says the line is held, while the host that gates it still pushes it.
  it.effect('a line another host gates cannot be withdrawn, and the answer says so', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        const cachy = yield* t.host('cachy')
        yield* m1.enqueue('a', 'me')
        yield* m1.enqueue('b', 'me')
        yield* m1.leases.claim([line(1, 'a')], 'm1')
        const refused = yield* Effect.flip(cachy.cancel('a', 'me'))
        assert.include(refused.message, 'cannot withdraw a running line')
        assert.strictEqual((yield* cachy.cancel('b', 'me'))._tag, 'Cancelled')
        assert.deepStrictEqual(yield* t.states('cachy'), ['1 a running', '2 b cancelled'])
      }),
    ),
  )

  it.effect('a killed host’s line lands on another one after its lease, and the late host may not push it', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        const cachy = yield* t.host('cachy')
        yield* m1.enqueue('a', 'me')
        yield* m1.leases.claim([line(1, 'a')], 'm1')
        assert.deepStrictEqual(yield* cachy.leases.claim([line(1, 'a')], 'cachy'), [])
        yield* TestClock.adjust(leaseMillis + 1)
        assert.deepStrictEqual(yield* cachy.leases.claim([line(1, 'a')], 'cachy'), [line(1, 'a')])
        yield* m1.leases.during({
          lane: 1,
          lines: [line(1, 'a')],
          mine: Effect.succeed(false),
          gate: Effect.gen(function* () {
            assert.strictEqual(yield* m1.leases.turn(1).take, 'lost')
          }),
        })
      }),
    ),
  )

  // Planted fault: a copy that trusts only its marker appends the same rows twice.
  it.effect('a sync that died between its rows and its marker writes no row twice', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        const before = yield* t.text('m1')
        const marker = Option.getOrThrow(yield* SharedMarkers.read(`${t.root}/m1`))
        yield* SharedMarkers.write(`${t.root}/m1`, { ...marker, cursor: 0 })
        yield* m1.sync
        assert.strictEqual(yield* t.text('m1'), before)
      }),
    ),
  )

  it.effect('while the store is away the copy still reads, and a write says so instead of forking the queue', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        const away = Effect.fail(new LandingStoreUnavailable({ message: 'no route', hint: 'wait' }))
        const cut = yield* t.ledgerOn('m1', { ...t.store, events: () => away, enqueue: () => away, claim: () => away })
        const before = yield* t.text('m1')
        assert.deepStrictEqual(
          (yield* cut.latest).map(row => row.branch),
          ['a'],
        )
        assert.strictEqual((yield* Effect.flip(cut.enqueue('b', 'me')))._tag, 'LandingQueueUnavailable')
        assert.deepStrictEqual(yield* cut.leases.claim([line(1, 'a')], 'm1'), [], 'nothing gates without a lease')
        assert.strictEqual(yield* t.text('m1'), before)
      }),
    ),
  )
})

describe('share and unshare', () => {
  /** The way out a refusal names; a file error has none, so its message is what a failed check shows. */
  const wayOut = (error: Effect.Error<ReturnType<typeof openLandingLedger>>) => ('hint' in error ? error.hint : error.message)

  it.effect('a key without a share, and a share without its key, are refused with the way out', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.fs.makeDirectory(`${t.root}/m1`)
        const place = t.place('m1')
        const early = yield* Effect.flip(openLandingLedger(place))
        assert.include(wayOut(early), 'landq.sh share')
        yield* shareQueue(place, { replace: false, by: 'me' })
        assert.isTrue(Option.isSome((yield* openLandingLedger(place)).leases))
        const lost = yield* Effect.flip(openLandingLedger({ ...place, sharedStore: Option.none() }))
        assert.include(wayOut(lost), 'landq.sh unshare')
        const other = yield* Effect.flip(openLandingLedger({ ...place, sharedStore: Option.some({ url: 'https://other', tokenFile: Option.none() }) }))
        assert.include(other.message, 'https://other')
      }),
    ),
  )

  it.effect('neither runs beside a consumer, and lines this ledger does not know are named, not dropped', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.fs.makeDirectory(`${t.root}/m1/consumer.lock`, { recursive: true })
        const place = t.place('m1')
        assert.include((yield* Effect.flip(shareQueue(place, { replace: false, by: 'me' }))).message, 'a consumer holds this queue')
        yield* t.fs.remove(`${t.root}/m1/consumer.lock`, { recursive: true })
        yield* t.store.enqueue({ branch: 'theirs', by: 'me' })
        const own = yield* makeLandingLedger({ directory: `${t.root}/m1` })
        yield* own.enqueue('a', 'me')
        yield* own.enqueue('b', 'me')
        assert.include((yield* Effect.flip(shareQueue(place, { replace: false, by: 'me' }))).message, '1 theirs')
        assert.isTrue(Option.isNone(yield* SharedMarkers.read(place.directory)), 'a refused share leaves the queue on its own ledger')
        yield* shareQueue(place, { replace: true, by: 'me' })
        assert.deepStrictEqual(
          (yield* t.store.snapshot).lines.filter(found => found.state === 'queued').map(found => found.branch),
          ['a', 'b'],
        )
      }),
    ),
  )

  it.effect('unshare keeps every line and number, and waits for the gates; offline requeues what it last saw running', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* t.host('cachy')
        yield* m1.enqueue('a', 'me')
        yield* m1.leases.claim([line(1, 'a')], 'm1')
        assert.include((yield* Effect.flip(unshareQueue(t.place('m1'), { offline: false }))).message, '1 batch(es) gating')
        assert.deepStrictEqual(yield* unshareQueue(t.place('m1'), { offline: true }), { _tag: 'Left', requeued: 1 })
        assert.deepStrictEqual(yield* t.states('m1'), ['1 a queued'])
        const own = yield* openLandingLedger({ ...t.place('m1'), sharedStore: Option.none() })
        assert.strictEqual((yield* own.ledger.enqueue('b', 'me')).seq, 2)

        yield* m1.leases.giveBack([]).pipe(Effect.ignore)
        assert.deepStrictEqual(yield* unshareQueue(t.place('cachy'), { offline: false }), { _tag: 'Left', requeued: 0 })
        assert.deepStrictEqual(yield* t.states('cachy'), ['1 a queued'])
      }),
    ),
  )
})

describe('the consumer on a shared queue', () => {
  const consumerOn = Effect.fnUntraced(function* (input: {
    readonly directory: string
    readonly ledger: Effect.Success<ReturnType<typeof makeSharedLandingLedger>>
    readonly lander: string
    readonly gate: (branches: string) => Effect.Effect<void>
    readonly ports?: Partial<ConsumerPorts>
    /** A second lane on this lander, and the consumer's own update. */
    readonly second?: { readonly lander: string; readonly selfUpdate: SelfUpdate }
  }) {
    const { directory, ledger, lander } = input
    const fs = yield* FileSystem.FileSystem
    const logs = yield* Ref.make<ReadonlyArray<string>>([])
    const queued = Effect.map(ledger.latest, rows => rows.filter(row => row.state === 'queued').map(row => `${String(row.seq)}:${row.branch}`)).pipe(
      Effect.orDie,
    )
    const ports: ConsumerPorts = {
      next: (_lander, exclude) =>
        Effect.gen(function* () {
          const files = Option.isSome(exclude) ? (yield* fs.readFileString(exclude.value.file)).split('\n') : []
          const left = (yield* queued).filter(item => !files.includes(`${item.split(':')[1]?.slice(0, 1) ?? ''}.ts`))

          return left.length === 0 ? '' : `selected\n${left.join('\n')}\n`
        }).pipe(Effect.orDie),
      queued,
      waitsFor: () => Effect.succeed(Option.none()),
      chooseFirst: () => Effect.succeed(Option.some({ lander, driftOk: true })),
      chooseSecond: () => Effect.succeed(Option.fromNullishOr(input.second?.lander)),
      stackable: () => Effect.succeed(false),
      lane: (_lane, _lander, _mode, lines) =>
        Effect.gen(function* () {
          yield* input.gate(lines.map(found => found.branch).join(','))
          for (const found of lines) yield* ledger.append(found.seq, found.branch, 'pushed', `on ${lander}`)
        }).pipe(Effect.orDie),
      syncTo: () => Effect.void,
      // A branch changes the file its first letter names, so `a` and `a2` share one.
      lineFiles: (_host, branch) => Effect.succeed(Option.some(`${branch.slice(0, 1)}.ts`)),
      probeBad: () => Effect.succeed(false),
      ownerAlive: () => Effect.succeed(false),
      stopOwner: () => Effect.void,
      probeGate: () => Effect.succeed('gone'),
      attach: () => Effect.void,
      importLegacy: Effect.void,
      expire: Effect.void,
      tick: Effect.void,
      affinity: () => Effect.succeed(Option.none()),
      log: text => Ref.update(logs, all => [...all, text]),
      ...input.ports,
    }
    const consumer = yield* makeLandingConsumer({
      directory,
      ledger,
      leases: Option.some(ledger.leases),
      ports,
      landers: [lander, ...(input.second === undefined ? [] : [input.second.lander])],
      lanes: input.second === undefined ? 1 : 2,
      laneMinPending: 1,
      laneTrySeconds: 0,
      pollMillis: 5,
      heartbeatSeconds: 60,
      stopWhenEmpty: true,
      pid: '777',
      hostname: lander,
      selfUpdate: Option.fromNullishOr(input.second?.selfUpdate),
    })

    return { consumer, logs }
  })

  // Planted fault: a first lane that asks for its batch without `exclude` takes `a2` beside the `a` m1 still gates.
  it.live(
    'a second host gates what misses the first host’s files, and the shared rest once that landed',
    () =>
      run(
        Effect.gen(function* () {
          const t = yield* fixture
          const m1 = yield* t.host('m1')
          const cachy = yield* t.host('cachy')
          yield* m1.enqueue('a', 'me')
          const gating = yield* Deferred.make<void>()
          const finish = yield* Deferred.make<void>()
          const gated = yield* Ref.make<ReadonlyArray<string>>([])
          const one = yield* consumerOn({
            directory: `${t.root}/m1`,
            ledger: m1,
            lander: 'm1',
            gate: branches =>
              Effect.andThen(
                Effect.andThen(
                  Ref.update(gated, all => [...all, `m1 ${branches}`]),
                  Deferred.succeed(gating, undefined),
                ),
                Deferred.await(finish),
              ),
          })
          const first = yield* Effect.forkScoped(one.consumer.run())
          yield* Deferred.await(gating)
          yield* cachy.enqueue('a2', 'me')
          yield* cachy.enqueue('b', 'me')
          const two = yield* consumerOn({
            directory: `${t.root}/cachy`,
            ledger: cachy,
            lander: 'cachy',
            // m1's gate ends once this host's first batch is on its lander.
            gate: branches =>
              Effect.andThen(
                Ref.update(gated, all => [...all, `cachy ${branches}`]),
                Deferred.succeed(finish, undefined),
              ).pipe(Effect.asVoid),
          })
          yield* two.consumer.run()
          yield* Fiber.join(first)
          const seen = yield* Ref.get(gated)
          assert.deepStrictEqual(seen.slice(0, 2), ['m1 a', 'cachy b'])
          assert.strictEqual(seen.filter(entry => entry.endsWith(' a2')).length, 1, 'one host gated the shared line, once')
          yield* m1.sync
          assert.deepStrictEqual(yield* t.states('m1'), ['1 a pushed', '2 a2 pushed', '3 b pushed'])
        }),
      ),
    // Two consumers poll one store on disk: under a second alone, over 10 s on a landing host at load 27.
    40_000,
  )

  it.live('a host with no lander logs why and leaves the line to the others', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        const before = yield* t.text('m1')
        const { consumer, logs } = yield* consumerOn({
          directory: `${t.root}/m1`,
          ledger: m1,
          lander: 'm1',
          gate: () => Effect.void,
          ports: { chooseFirst: () => Effect.succeed(Option.none()) },
        })
        yield* consumer.run()
        assert.strictEqual(yield* t.text('m1'), before)
        assert.isTrue((yield* Ref.get(logs)).some(text => text.includes('1 a: no lander can land it')))
      }),
    ),
  )

  // Planted fault: hand lane 2's gate over here too, and its lease ends while it still gates: `moved with b running`.
  it.live('a host that updates its own code hands no gate over: the update waits for both lanes', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        const second = yield* Deferred.make<void>()
        const finish = yield* Deferred.make<void>()
        const ticks = yield* Ref.make(Option.none<number>())
        const moved = yield* Ref.make<ReadonlyArray<string>>([])
        const stateOfB = Effect.map(m1.latest, rows => rows.find(row => row.branch === 'b')?.state ?? 'none').pipe(Effect.orDie)
        const said = yield* Ref.make<ReadonlyArray<string>>([])
        const { consumer } = yield* consumerOn({
          directory: `${t.root}/m1`,
          ledger: m1,
          lander: 'm1',
          gate: branches =>
            branches === 'a'
              ? Effect.andThen(Effect.orDie(m1.enqueue('b', 'me')), Deferred.await(second))
              : Effect.andThen(Deferred.succeed(second, undefined), Deferred.await(finish)),
          ports: {
            log: text =>
              Effect.andThen(
                Ref.update(said, all => [...all, text]),
                text.includes('no new batch until') ? Ref.set(ticks, Option.some(0)) : Effect.void,
              ),
            // Lane 2 ends three rounds after the update was announced, so a hand-over would have come first.
            tick: Effect.gen(function* () {
              const seen = yield* Ref.updateAndGet(
                ticks,
                Option.map(count => count + 1),
              )
              if (Option.isSome(seen) && seen.value >= 3) yield* Deferred.succeed(finish, undefined)
            }),
          },
          second: {
            lander: 'm1b',
            selfUpdate: {
              every: 0,
              limit: 7200,
              gates: 1,
              behind: Effect.map(Deferred.isDone(second), started =>
                started ? Option.some({ from: 'a'.repeat(40), to: 'b'.repeat(40), drain: true, changed: 'tooling/land-queue/land-git.sh' }) : Option.none(),
              ),
              moveTo: () =>
                Effect.gen(function* () {
                  const state = yield* stateOfB
                  yield* Ref.update(moved, all => [...all, `moved with b ${state}`])

                  return Option.none()
                }),
            },
          },
        })
        yield* consumer.run()
        assert.deepStrictEqual(yield* Ref.get(moved), ['moved with b pushed'])
        assert.isTrue((yield* Ref.get(said)).some(text => text.includes('until both lanes are idle')))
        assert.strictEqual((yield* t.store.snapshot).leases.length, 0)
      }),
    ),
  )

  // Planted fault: note the update on a shared queue too, and this host rewrites a line the others may be taking.
  it.live('a host that updates its own code writes nothing on the lines the others may take', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        yield* m1.append(1, 'a', 'queued', 'the queue updates itself: waits for lane 2')
        const before = yield* t.text('m1')
        assert.include(before, 'the queue updates itself')
        const { consumer } = yield* consumerOn({
          directory: `${t.root}/m1`,
          ledger: m1,
          lander: 'm1',
          gate: () => Effect.void,
          ports: { chooseFirst: () => Effect.succeed(Option.none()) },
        })
        yield* consumer.run()
        assert.strictEqual(yield* t.text('m1'), before)
      }),
    ),
  )

  it.live('a consumer that starts after a clean stop gives the leases its host still holds back', () =>
    run(
      Effect.gen(function* () {
        const t = yield* fixture
        const m1 = yield* t.host('m1')
        yield* m1.enqueue('a', 'me')
        yield* m1.leases.claim([line(1, 'a')], 'm1')
        const next = yield* t.ledgerOn('m1')
        const { consumer } = yield* consumerOn({ directory: `${t.root}/m1`, ledger: next, lander: 'm1', gate: () => Effect.void })
        yield* consumer.run()
        assert.deepStrictEqual(yield* t.states('m1'), ['1 a pushed'])
      }),
    ),
  )
})
