import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { IdleTime } from '@notrecode/kernel-test/idle-time'
import { Array, Clock, Deferred, Effect, Fiber, FileSystem, Layer, Option, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LaneGate, makeLandingLane } from '../src/landing-lane.ts'
import { makeLandingLedger } from '../src/landing-ledger.ts'
import { makeLandingPush } from '../src/landing-push.ts'
import { makeLandingVerdicts } from '../src/landing-verdicts.ts'
import { type ProgramGate, programGates } from './program-gates.ts'
import { gitRunner, readyRepositories } from './ready-repositories.ts'

/**
 * What one lane decides about its batch (integration-queue-step2 S6b): the budget, the grace, the verdict wait, the reds
 * at the budget, the split, the push and the ledger's rows. The gate is a program of this process (`programGates`) and
 * time passes only while the lane waits (`IdleTime`), so the limits are the size production uses. The files, git and the
 * lander's read-only step scripts are real; `fleet-lane.test.ts` has the gate's own processes, ssh and re-attaching.
 */
const consumer = '4242'
const limits = { budget: 600, pollSeconds: 30, graceSeconds: 60, verdictSeconds: 180, tickMillis: 30_000 }

const copyRepositories = readyRepositories()

const lateLine = 'gate over its budget alone: split the line'

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lane-decisions-' })
  const git = yield* gitRunner
  const origin = path.join(root, 'origin.git')
  const lander = path.join(root, 'lander')
  const queue = path.join(root, 'q')
  const gates = path.join(root, 'gates')
  yield* fs.makeDirectory(path.join(queue, 'consumer.lock'), { recursive: true })
  yield* fs.makeDirectory(path.join(queue, 'probe'), { recursive: true })
  yield* fs.makeDirectory(gates, { recursive: true })
  yield* fs.writeFileString(path.join(queue, 'consumer.lock', 'owner'), `${consumer} host 0 run\n`)
  yield* fs.writeFileString(path.join(queue, 'probe', 'host-a'), '0|ok\n')
  yield* fs.writeFileString(
    path.join(queue, 'probe', 'host-a.env'),
    `LANDER_CLONE=${lander}\nLANDER_GATES=${gates}\nLANDER_GATES_FILE=${path.join(root, 'gates.jsonl')}\nLANDER_KNOWN_REDS=${path.join(root, 'known-reds.txt')}\n`,
  )
  let script: (gate: ProgramGate) => Effect.Effect<number, unknown> = () => Effect.succeed(0)
  let running = 0
  const detached = yield* programGates(gate =>
    Effect.acquireUseRelease(
      Effect.sync(() => (running += 1)),
      () => script(gate),
      () => Effect.sync(() => (running -= 1)),
    ),
  )
  const ledger = yield* makeLandingLedger({ directory: queue })
  const sent: Array<string> = []
  const lane = (
    options: {
      readonly deleteLanded?: { readonly script: string; readonly repo: string; readonly log: string; readonly jjRepo: string }
      readonly spareFailed?: (why: string) => Effect.Effect<void>
    } = {},
  ) =>
    Effect.gen(function* () {
      const pusher = yield* makeLandingPush({
        directory: queue,
        repo: path.join(queue, 'git'),
        origin: Option.some(origin),
        lane: 1,
        consumerPid: consumer,
        alive: () => Effect.succeed(true),
      })

      return yield* makeLandingLane({
        directory: queue,
        ledger,
        pusher,
        verdicts: makeLandingVerdicts({ ledger, guard: Option.none(), main: '', spare: options.spareFailed !== undefined }),
        lane: 1,
        host: { name: 'host-a', config: '/l/lander.conf', command: 'gate', ssh: 'host-a', local: true },
        limits,
        gates: detached,
        // The deadline and the kill of the lander's lock holder are recorded, never run: no real gate can be ended here.
        run: remote => Effect.sync(() => sent.push(remote) < 0),
        read: remote =>
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(ChildProcess.make('bash', ['-c', remote], { stdin: 'ignore' }))
            const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
            yield* handle.exitCode

            return out.trim()
          }).pipe(
            Effect.scoped,
            Effect.orElseSucceed(() => ''),
          ),
        remote: clone => clone,
        appendRemote: () => Effect.void,
        logFile: path.join(root, 'land-queue.log'),
        spareFailed: Option.fromNullishOr(options.spareFailed),
        deleteLanded: Option.fromNullishOr(options.deleteLanded),
      })
    })
  const events = (seq: number) => Effect.map(ledger.rows, rows => Array.filter(rows, row => row.seq === seq).map(row => `${row.state} ${row.detail}`))
  /** A branch is moved and read as the file git keeps it in, renamed into place as git does: no process for either. */
  const setBranch = (repo: string, ref: string, sha: string) =>
    Effect.gen(function* () {
      const next = path.join(repo, `${path.basename(ref)}.next`)
      yield* fs.writeFileString(next, `${sha}\n`)
      yield* fs.rename(next, path.join(repo, ref))
    })
  const main = Effect.map(fs.readFileString(path.join(origin, 'refs', 'heads', 'main')), text => text.trim())
  /** The lander's new commit on `parent`, where land-git leaves it: its `_lander` branch. */
  const commit = (parent: string, message: string) =>
    Effect.gen(function* () {
      const sha = yield* git(lander, ['commit-tree', '-p', parent, '-m', message, `${parent}^{tree}`])
      yield* setBranch(lander, '.git/refs/heads/_lander', sha)

      return sha
    })
  const step = (name: string, rc?: number, log?: string) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(path.join(gates, `${name}.cmd`), '')
      if (rc !== undefined) yield* fs.writeFileString(path.join(gates, `${name}.rc`), `${String(rc)}\n`)
      if (log !== undefined) yield* fs.writeFileString(path.join(gates, `${name}.log`), log)
    })

  return {
    fs,
    path,
    root,
    queue,
    gates,
    git,
    origin,
    lander,
    detached,
    lane,
    events,
    sent,
    spawner,
    ledger,
    commit,
    main,
    /** Another lane's push, straight into origin. */
    pushOther: Effect.gen(function* () {
      const before = yield* main
      yield* setBranch(origin, 'refs/heads/main', yield* git(origin, ['commit-tree', '-p', before, '-m', 'other', `${before}^{tree}`]))
    }),
    step,
    /** The lander reads origin's objects where they are, so a gate builds on origin's main without a fetch of its own. */
    repositories: Effect.gen(function* () {
      yield* copyRepositories(root)
      yield* fs.writeFileString(path.join(lander, '.git', 'objects', 'info', 'alternates'), `${path.join(origin, 'objects')}\n`)
      const quiet = '[maintenance]\n\tauto = false\n[receive]\n\tautogc = false\n'
      yield* Effect.forEach([path.join(origin, 'config'), path.join(lander, '.git', 'config')], file => fs.writeFileString(file, quiet, { flag: 'a' }))
    }),
    running: Effect.sync(() => running),
    gate: (program: (gate: ProgramGate) => Effect.Effect<number, unknown>) => Effect.sync(() => void (script = program)),
    lock: Effect.map(fs.readFileString(path.join(queue, 'push.lane1.lock')), text => {
      const [token = '', , , at = ''] = text.split('\t')

      return Option.some({ token, startedAt: Number(at) })
    }),
  }
})

type Fixture = Effect.Success<typeof fixture>

const verdict = {
  /** A line whose commit is ready to push. */
  ready: (gate: ProgramGate, branch: string, sha: string, options: { readonly token?: string; readonly batch?: number } = {}) =>
    Effect.gen(function* () {
      yield* gate.print(`LANDED ${options.token ?? gate.token} ${sha}`)
      yield* gate.print('GATE_RECORD {"v":1,"verdict":"READY"}')
      yield* gate.print(`VERDICT agent-imp-${branch} READY (git batch of ${String(options.batch ?? 1)}) ${sha} gate 1m`)
    }),
  red: (gate: ProgramGate, branch: string) =>
    Effect.gen(function* () {
      yield* gate.print('GATE_RECORD {"v":1,"verdict":"NOT_PUSHED"}')
      yield* gate.print(`VERDICT agent-imp-${branch} NOT_PUSHED agent-imp-${branch} gate=tests first=reds`)
    }),
  split: (gate: ProgramGate) => gate.print('BATCH_FAILED gate=tests {}'),
}

const refusedRed = (seq: number, branch: string) => `refused NOT_PUSHED (full reds: landq.sh log ${String(seq)}) agent-imp-${branch} gate=tests first=reds`

/** Far past every limit: a gate that prints nothing until something ends it. */
const forever = (gate: ProgramGate) => Effect.as(gate.wait(86_400), 0)

const scripts = {
  green: (t: Fixture) => (gate: ProgramGate) =>
    Effect.gen(function* () {
      const [branch = ''] = gate.branches
      yield* verdict.ready(gate, branch, yield* t.commit('main', branch))

      return 0
    }),
  /** Its system step went red long before the budget; its tests step is green, and then nothing comes. */
  redSlow: (t: Fixture) => (gate: ProgramGate) =>
    Effect.gen(function* () {
      yield* t.step(
        'system',
        1,
        'stdout | p/stub.system.test.ts > prints a fake run\n FAIL  p/stub.system.test.ts > what the stub printed\n\n⎯⎯⎯ Failed Tests 2 ⎯⎯⎯\n\n FAIL  |system| p/a.system.test.ts > a > b\n FAIL  p/c.system.test.ts > c 12ms\n\n Test Files  2 failed (2)\n',
      )
      yield* t.step('tests', 0)

      return yield* forever(gate)
    }),
  /** The first line lands; the second is gated only once origin's main holds the first, which `early` then says. */
  split:
    (t: Fixture, options: { readonly early: Deferred.Deferred<void>; readonly hold: Effect.Effect<void>; readonly secondRed: boolean }) =>
    (gate: ProgramGate) =>
      Effect.gen(function* () {
        const [first = '', second = ''] = gate.branches
        yield* verdict.split(gate)
        const sha = yield* t.commit('main', first)
        yield* verdict.ready(gate, first, sha)
        for (let look = 0; look < 30; look++) {
          if ((yield* t.main) === sha) {
            yield* Deferred.succeed(options.early, undefined)
            break
          }
          yield* gate.wait(limits.tickMillis / 1000)
        }
        yield* options.hold
        if (options.secondRed) yield* verdict.red(gate, second)
        else yield* verdict.ready(gate, second, yield* t.commit(sha, second))

        return 0
      }),
}

const elapsed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis
    yield* effect

    return ((yield* Clock.currentTimeMillis) - start) / 1000
  })

const platform = IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer))
const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(platform))

describe('fleet lane decisions', () => {
  it.live('delete_landed deletes a pushed line on origin and, with delete_landed_jj, forgets its local jj bookmarks', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        const { fs, path, root, git, origin, lander, lane, spawner } = t
        yield* t.repositories
        const jj = (cwd: string, args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make('jj', [...args], {
                cwd,
                stdin: 'ignore',
                env: { JJ_USER: 't', JJ_EMAIL: 't@t', JJ_CONFIG: path.join(root, 'no-jj-config.toml') },
                extendEnv: true,
              }),
            )
            const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
            yield* handle.exitCode

            return out.trim()
          }).pipe(Effect.scoped)
        yield* git(lander, ['push', '-q', 'origin', ...['l-a', 'autofix-l-a', 'l-other'].map(branch => `main:refs/heads/${branch}`)])
        const local = path.join(root, 'local')
        yield* fs.makeDirectory(local)
        yield* jj(local, ['git', 'init'])
        yield* jj(local, ['bookmark', 'create', 'l-a', 'autofix-l-a', 'l-other', '-r', '@'])
        yield* t.gate(scripts.green(t))
        const script = new URL('../../../tooling/land-queue/delete-landed.ts', import.meta.url).pathname
        const log = path.join(root, 'delete-landed.log')
        yield* (yield* lane({ deleteLanded: { script, repo: lander, log, jjRepo: local } })).land('selected', [{ seq: 9, branch: 'l-a' }])

        const heads = yield* git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
        assert.deepStrictEqual(heads.split('\n').toSorted(), ['l-other', 'main'])
        const bookmarks = yield* jj(local, ['bookmark', 'list', '-T', 'name ++ "\\n"'])
        assert.deepStrictEqual(bookmarks.split('\n'), ['l-other'], yield* fs.readFileString(log))
        assert.include(yield* fs.readFileString(log), 'FORGOT l-a autofix-l-a')
      }),
    ),
  )

  for (const batch of [
    { name: 'one of two lines left out by a peer conflict', peer: true, branches: ['l-a', 'l-b'], kept: ['l-b'] },
    { name: 'every line but one left out by a peer conflict', peer: true, branches: ['l-a', 'l-b', 'l-c'], kept: ['l-b', 'l-c'] },
    { name: 'no conflict', peer: false, branches: ['l-a', 'l-b'], kept: [] },
  ])
    it.live(`a pushed batch deletes only the branches its push carried: ${batch.name}`, () =>
      live(
        Effect.gen(function* () {
          const t = yield* fixture
          const { fs, path, root, lander, lane, events } = t
          yield* t.repositories
          yield* t.gate(gate =>
            Effect.gen(function* () {
              const [first = '', ...rest] = gate.branches
              if (batch.peer) {
                const sha = yield* t.commit('main', first)
                yield* Effect.forEach(rest, branch => gate.print(`VERDICT agent-imp-${branch} PEER_CONFLICT f.txt (with ${first})`))
                yield* verdict.ready(gate, first, sha)

                return 0
              }
              let parent = 'main'
              // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each commit stands on the one before
              for (const branch of gate.branches) {
                parent = yield* t.commit(parent, branch)
                yield* verdict.ready(gate, branch, parent, { batch: gate.branches.length })
              }

              return 0
            }),
          )
          // The hook only says what it was asked: the case above runs the real one.
          const script = path.join(root, 'delete-landed.sh')
          yield* fs.writeFileString(script, 'echo "asked: $*"\n')
          const log = path.join(root, 'delete-landed.log')
          yield* (yield* lane({ deleteLanded: { script, repo: lander, log, jjRepo: '' } })).land(
            'selected',
            batch.branches.map((branch, index) => ({ seq: 9 + index, branch })),
          )

          for (const [index, branch] of batch.branches.entries())
            assert.match(
              (yield* events(9 + index)).at(-1) ?? '',
              batch.kept.includes(branch) ? /^queued requeued after a conflict with its batch peer/u : /^pushed /u,
            )
          const pushed = batch.branches.filter(branch => !batch.kept.includes(branch))
          assert.deepStrictEqual((yield* fs.readFileString(log)).match(/asked: .*/gu), [`asked: origin ${pushed.join(' ')}`])
        }),
      ),
    )

  it.live('a lander that answers nothing is a host failure: probe forgotten, host down, batch requeued', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, queue, lane, gate, events } = yield* fixture
        yield* gate(() => Effect.succeed(255))
        const trailer = yield* (yield* lane()).land('selected', [{ seq: 2, branch: 'l-b' }])
        assert.isTrue(Option.isNone(trailer))
        assert.deepStrictEqual(yield* events(2), ['host-failed lander host-a answered nothing (ssh 255)', 'queued requeued after a host failure'])
        assert.isFalse(yield* fs.exists(path.join(queue, 'probe', 'host-a')))
        assert.isTrue((yield* fs.readFileString(path.join(queue, 'down', 'host-a'))).endsWith(' ssh 255\n'))
      }),
    ),
  )

  it.live('a spare lander that answers nothing records its failure and requeues the line, never toward a refusal', () =>
    live(
      Effect.gen(function* () {
        const { lane, gate, events } = yield* fixture
        yield* gate(() => Effect.succeed(255))
        const failures: Array<string> = []
        const spare = yield* lane({ spareFailed: why => Effect.sync(() => void failures.push(why)) })
        yield* spare.land('selected', [{ seq: 2, branch: 'l-b' }])
        yield* spare.land('selected', [{ seq: 2, branch: 'l-b' }])
        yield* spare.land('selected', [{ seq: 2, branch: 'l-b' }])
        assert.deepStrictEqual(
          failures,
          Array.makeBy(3, () => 'lander host-a answered nothing (ssh 255)'),
        )
        assert.deepStrictEqual((yield* events(2)).at(-1), 'queued requeued after a spare lander failed')
      }),
    ),
  )

  it.live('records a refusal with no push and keeps its honest gate record', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, root, lane, gate, events } = yield* fixture
        yield* gate(gate => Effect.as(verdict.red(gate, 'l-c'), 0))
        yield* (yield* lane()).land('selected', [{ seq: 3, branch: 'l-c' }])
        assert.deepStrictEqual(yield* events(3), [refusedRed(3, 'l-c')])
        assert.strictEqual((yield* fs.readFileString(path.join(root, 'gates.jsonl'))).trim(), '{"v":1,"verdict":"NOT_PUSHED"}')
      }),
    ),
  )

  it.live('past its budget the gate is told to land what it has, ended after the grace, names the step it timed out at, and refuses a lone line', () =>
    live(
      Effect.gen(function* () {
        const { lane, gate, step, events, sent, running } = yield* fixture
        yield* gate(gate => Effect.andThen(Effect.andThen(step('typecheck', 0), step('tests')), forever(gate)))
        const took = yield* elapsed((yield* lane()).land('selected', [{ seq: 4, branch: 'l-d' }]))
        const [failed = '', refused = ''] = yield* events(4)
        assert.match(failed, /^host-failed gate over its 600 s budget, timed out at step tests \d+s, after landing what it had$/u)
        assert.isTrue(refused.startsWith(`refused ${lateLine}`), refused)
        assert.isTrue(sent.some(remote => remote.endsWith("/landq.deadline'")))
        assert.isTrue(sent.some(remote => remote.includes('/tmp/land-git.lock/pid')))
        assert.strictEqual(yield* running, 0, 'the gate past its budget still runs')
        assert.isAtLeast(took, limits.budget + limits.graceSeconds)
        assert.isBelow(took, limits.budget + limits.graceSeconds + 3 * limits.pollSeconds)
      }),
    ),
  )

  it.live('past its budget and grace a gate whose steps have all ended gets the verdict wait, and its late verdict is pushed', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.repositories
        yield* t.gate(gate =>
          Effect.gen(function* () {
            yield* t.step('typecheck', 0)
            yield* t.step('tests', 0)
            yield* gate.wait(limits.budget + limits.graceSeconds + 120)

            return yield* scripts.green(t)(gate)
          }),
        )
        yield* (yield* t.lane()).land('selected', [{ seq: 15, branch: 'l-o' }])
        const pushed = yield* t.main
        assert.deepStrictEqual(yield* t.events(15), [`pushed (git batch of 1) ${pushed} gate 1m`])
      }),
    ),
  )

  it.live('past its budget and grace a gate whose step state reads empty gets no verdict wait: an empty read is never "ended"', () =>
    live(
      Effect.gen(function* () {
        const { lane, gate, events } = yield* fixture
        yield* gate(forever)
        const took = yield* elapsed((yield* lane()).land('selected', [{ seq: 16, branch: 'l-p' }]))
        assert.isBelow(took, limits.budget + limits.graceSeconds + limits.verdictSeconds)
        const [failed = ''] = yield* events(16)
        assert.strictEqual(failed, 'host-failed gate over its 600 s budget, with no step state read from the lander, after landing what it had')
      }),
    ),
  )

  it.live('a gate whose steps have all ended but that never prints a verdict is still killed once the verdict wait runs out', () =>
    live(
      Effect.gen(function* () {
        const { lane, gate, step, events } = yield* fixture
        yield* gate(gate => Effect.andThen(step('tests', 0), forever(gate)))
        const took = yield* elapsed((yield* lane()).land('selected', [{ seq: 17, branch: 'l-q' }]))
        assert.isAtLeast(took, limits.budget + limits.graceSeconds + limits.verdictSeconds)
        assert.isBelow(took, limits.budget + limits.graceSeconds + limits.verdictSeconds + 3 * limits.pollSeconds)
        const [failed = ''] = yield* events(17)
        assert.strictEqual(failed, 'host-failed gate over its 600 s budget, after every step ended, no verdict 180 s later, after landing what it had')
      }),
    ),
  )

  it.live('a batch that fails after its deadline splits: its bisection gates get a fresh budget instead of the kill', () =>
    live(
      Effect.gen(function* () {
        const { lane, gate, events, sent } = yield* fixture
        yield* gate(gate =>
          Effect.gen(function* () {
            // Two looks past the budget: a kill that skipped the grace would come first.
            yield* gate.wait(limits.budget + limits.graceSeconds + 10)
            yield* verdict.split(gate)
            yield* Effect.forEach(gate.branches, branch => Effect.andThen(gate.wait(400), verdict.red(gate, branch)))

            return 0
          }),
        )
        yield* (yield* lane()).land('selected', [
          { seq: 18, branch: 'l-r' },
          { seq: 19, branch: 'l-s' },
        ])
        assert.isTrue(
          sent.some(remote => remote.endsWith("/landq.deadline'")),
          'the batch failed before its deadline',
        )
        assert.deepStrictEqual(yield* events(18), [refusedRed(18, 'l-r')])
        assert.deepStrictEqual(yield* events(19), [refusedRed(19, 'l-s')])
      }),
    ),
  )

  it.live('a batch that splits gives each bisection gate its own budget instead of killing the gates after the first', () =>
    live(
      Effect.gen(function* () {
        const { lane, gate, events, sent } = yield* fixture
        yield* gate(gate =>
          Effect.gen(function* () {
            yield* verdict.split(gate)
            yield* gate.wait(400)
            yield* Effect.forEach(gate.branches, branch => Effect.andThen(verdict.red(gate, branch), gate.wait(400)))

            return 0
          }),
        )
        yield* (yield* lane()).land('selected', [
          { seq: 11, branch: 'l-k' },
          { seq: 12, branch: 'l-l' },
        ])
        assert.deepStrictEqual(sent, [], 'a gate inside its own budget was given a deadline')
        assert.deepStrictEqual(yield* events(11), [refusedRed(11, 'l-k')])
        assert.deepStrictEqual(yield* events(12), [refusedRed(12, 'l-l')])
      }),
    ),
  )

  const redAtBudget = (input: {
    readonly name: string
    readonly gateMain?: string
    readonly rerunning?: boolean
    readonly knownReds?: ReadonlyArray<string>
    readonly expected: ReadonlyArray<string>
  }) =>
    it.live(input.name, () =>
      live(
        Effect.gen(function* () {
          const t = yield* fixture
          const { fs, path, root, gates } = t
          yield* t.gate(scripts.redSlow(t))
          if (input.gateMain !== undefined) yield* fs.writeFileString(path.join(gates, 'main.sha'), `${input.gateMain}\n`)
          if (input.rerunning === true) yield* fs.writeFileString(path.join(gates, 'main-rerun.pid'), `${String(process.pid)}\n`)
          if (input.knownReds !== undefined)
            yield* fs.writeFileString(path.join(root, 'known-reds.txt'), `${['main abc 2026-12-18 05:00:00', ...input.knownReds].join('\n')}\n`)
          yield* (yield* t.lane()).land('selected', [{ seq: 6, branch: 'l-f' }])
          const rows = yield* t.events(6)
          assert.lengthOf(rows, input.expected.length, rows.join('\n'))
          for (const [index, row] of rows.entries()) assert.isTrue(row.startsWith(input.expected[index] ?? '\n'), row)
        }),
      ),
    )
  const refusedFor = (red: string, against: string) => [
    `refused red before its 600 s budget ran out: system ${red} (${red.includes('a.system') ? '+1 more, ' : ''}gate-logs/system.log on host-a; ${against})`,
  ]
  const overBudget = ['host-failed gate over its 600 s budget, ', `refused ${lateLine}`]

  redAtBudget({
    name: 'past its budget a lone line whose system or tests step already went red is refused naming the red test, not a host failure',
    expected: refusedFor('p/a.system.test.ts > a > b', 'not checked against main'),
  })
  redAtBudget({
    name: "past its budget a red already in main's known reds is dropped, and a test main's rerun passed is named not red on main",
    gateMain: 'abc',
    knownReds: ['checked p/a.system.test.ts', 'checked p/c.system.test.ts', 'red p/a.system.test.ts > a > b'],
    expected: refusedFor('p/c.system.test.ts > c', 'not red on main'),
  })
  // 2026-12-22 (seq 2903): served-view-swap was refused as "not red on main" because a known-reds file existed; main's
  // check had never run it, and the lander's own rerun on main found it red ten seconds after the refusal.
  redAtBudget({
    name: 'past its budget a test that never ran on main is not checked against main, whatever the known reds file holds',
    gateMain: 'abc',
    knownReds: ['checked *', 'checked p/x.test.ts', 'red p/a.system.test.ts > a > b'],
    expected: refusedFor('p/c.system.test.ts > c', 'not checked against main'),
  })
  redAtBudget({
    name: "past its budget a test checked on another main than the gate's is not checked against main",
    gateMain: 'def',
    knownReds: ['checked p/c.system.test.ts', 'red p/a.system.test.ts > a > b'],
    expected: refusedFor('p/c.system.test.ts > c', 'not checked against main'),
  })
  redAtBudget({
    name: 'past its budget a rerun on main still going is named, and its result is left to the known reds',
    gateMain: 'abc',
    rerunning: true,
    knownReds: ['red p/a.system.test.ts > a > b'],
    expected: refusedFor('p/c.system.test.ts > c', 'main rerun still running, its result goes to known reds'),
  })
  redAtBudget({
    name: 'past its budget a lone line whose only red the rerun on main found red too is never refused for it: the budget split takes it',
    gateMain: 'abc',
    knownReds: ['checked p/a.system.test.ts', 'checked p/c.system.test.ts', 'red p/a.system.test.ts > a > b', 'red p/c.system.test.ts > c'],
    expected: overBudget,
  })
  redAtBudget({
    name: 'past its budget a lone line whose only reds are red on main is refused for its budget, never for them',
    knownReds: ['red p/a.system.test.ts > a > b', 'red p/c.system.test.ts > c'],
    expected: overBudget,
  })

  it.live('past its budget a batch with a red step still splits: the red cannot be pinned on one line', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.gate(scripts.redSlow(t))
        yield* (yield* t.lane()).land('selected', [
          { seq: 7, branch: 'l-g' },
          { seq: 8, branch: 'l-h' },
        ])
        const [failed = ''] = yield* t.events(7)
        assert.match(failed, /^host-failed gate over its 600 s budget, /u)
      }),
    ),
  )

  it.live('a bisected batch that pushed its second half requeues the first half it could not push, never as a lander fault', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        yield* t.repositories
        yield* t.gate(gate =>
          Effect.gen(function* () {
            const [first = '', second = ''] = gate.branches
            yield* verdict.split(gate)
            yield* verdict.ready(gate, first, 'f'.repeat(40))
            yield* verdict.ready(gate, second, yield* t.commit('main', second))

            return 0
          }),
        )
        yield* (yield* t.lane()).land('selected', [
          { seq: 13, branch: 'l-m' },
          { seq: 14, branch: 'l-n' },
        ])
        const [requeued = '', ...rest] = yield* t.events(13)
        assert.deepStrictEqual(rest, [], requeued)
        // git's own reason rides along, one line: `fetch-failed` alone hid why cachyos refused #2925's commit.
        assert.match(requeued, /^queued verified commit not pushed: fetch-failed \(git: [^\n]+\); re-gating$/u)
        const pushed = yield* t.main
        assert.deepStrictEqual(yield* t.events(14), [`pushed (git batch of 1) ${pushed} gate 1m`])
      }),
    ),
  )

  for (const second of ['green', 'red'])
    it.live(`a split batch's green half is on main while the other half is still gated, which ends ${second}`, () =>
      live(
        Effect.gen(function* () {
          const t = yield* fixture
          const { git, origin, events } = t
          yield* t.repositories
          const base = yield* t.main
          const early = yield* Deferred.make<void>()
          yield* t.gate(scripts.split(t, { early, hold: Effect.void, secondRed: second === 'red' }))
          yield* (yield* t.lane()).land('selected', [
            { seq: 15, branch: 'l-o' },
            { seq: 16, branch: 'l-p' },
          ])
          assert.isTrue(yield* Deferred.isDone(early), 'the green half waited for the whole batch')
          const main = yield* t.main
          const first = second === 'red' ? main : yield* git(origin, ['rev-parse', 'main^'])
          assert.strictEqual(yield* git(origin, ['rev-parse', `${first}^`]), base)
          // Recorded once, when the batch ended.
          assert.deepStrictEqual(yield* events(15), [`pushed (git batch of 1) ${first} gate 1m`])
          assert.deepStrictEqual(yield* events(16), second === 'red' ? [refusedRed(16, 'l-p')] : [`pushed (git batch of 1) ${main} gate 1m`])
        }),
      ),
    )

  it.live('a consumer that dies after it pushed a green half finds that half on main and closes its line, never gating it again', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        const { git, origin, lane, events, ledger } = t
        yield* t.repositories
        const lines = [
          { seq: 17, branch: 'l-q' },
          { seq: 18, branch: 'l-r' },
        ]
        const running = 'batch of 2 on host-a (lane 1) mode=selected'
        yield* Effect.forEach(lines, line => ledger.append(line.seq, line.branch, 'running', running))
        const early = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        yield* t.gate(scripts.split(t, { early, hold: Deferred.await(release), secondRed: false }))
        const first = yield* Effect.forkScoped((yield* lane()).land('selected', lines))
        yield* Deferred.await(early)
        const attach = yield* t.lock
        yield* Fiber.interrupt(first)
        const half = yield* t.main
        assert.deepStrictEqual(yield* events(17), [`running ${running}`], 'the ledger does not say it was pushed yet')
        yield* Deferred.succeed(release, undefined)
        yield* (yield* lane()).land('selected', lines, attach)
        assert.deepStrictEqual(yield* events(17), [`running ${running}`, `pushed (git batch of 1) ${half} gate 1m`])
        const main = yield* t.main
        assert.deepStrictEqual(yield* events(18), [`running ${running}`, `pushed (git batch of 1) ${main} gate 1m`])
        assert.strictEqual(yield* git(origin, ['log', '--format=%s', 'main']), 'l-r\nl-q\nbase')
      }),
    ),
  )

  it.live('a green line another lane outruns every time is gated again, never refused for it, and never pushed on a main it was not gated on', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        const { git, origin, lane, events } = t
        yield* t.repositories
        // Another lane pushes while this gate runs, every time.
        yield* t.gate(gate =>
          Effect.gen(function* () {
            const [branch = ''] = gate.branches
            const main = yield* t.main
            const sha = yield* t.commit(main, branch)
            yield* t.pushOther
            yield* verdict.ready(gate, branch, sha)

            return 0
          }),
        )
        // Two landings: a second failure in a row is what refuses a line.
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- two landings of one line, one after the other
        for (let round = 0; round < 2; round++) yield* (yield* lane()).land('selected', [{ seq: 6, branch: 'l-f' }])
        const regated = 'running re-gating on new main (lane 1, the other lane pushed first)'
        const requeued = 'queued verified commit not pushed: main-moved; re-gating'
        assert.deepStrictEqual(yield* events(6), [regated, requeued, regated, requeued])
        assert.strictEqual(yield* git(origin, ['log', '--format=%s', 'main']), [...Array.replicate('other', 4), 'base'].join('\n'))
      }),
    ),
  )

  it.live('a foreign token is never pushed: requeued once, refused the second time', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        const { lane, events } = t
        yield* t.repositories
        const before = yield* t.main
        yield* t.gate(gate =>
          Effect.as(
            Effect.flatMap(t.commit('main', 'l-e'), sha => verdict.ready(gate, 'l-e', sha, { token: 'foreign' })),
            0,
          ),
        )
        yield* (yield* lane()).land('selected', [{ seq: 5, branch: 'l-e' }])
        yield* (yield* lane()).land('selected', [{ seq: 5, branch: 'l-e' }])
        assert.deepStrictEqual(yield* events(5), [
          'queued verified commit not pushed: token-mismatch; re-gating',
          'refused verified commit not pushed twice (token-mismatch)',
        ])
        assert.strictEqual(yield* t.main, before)
      }),
    ),
  )

  it.live('a consumer whose lease was taken while its gate ran pushes, records and clears nothing; the new owner lands it once', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        const { fs, path, queue, lane, events, ledger } = t
        yield* t.repositories
        const started = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        yield* t.gate(gate => Effect.andThen(Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(release)), scripts.green(t)(gate)))
        yield* ledger.append(1, 'l-a', 'running', 'batch of 1 on host-a (lane 1) mode=selected')
        const base = yield* t.main
        const owner = path.join(queue, 'consumer.lock', 'owner')
        const first = yield* Effect.forkScoped((yield* lane()).land('selected', [{ seq: 1, branch: 'l-a' }]))
        yield* Deferred.await(started)
        const attach = yield* t.lock
        // Its heartbeat stalled and another consumer took the lease; then the gate ends and the first consumer wakes.
        yield* fs.writeFileString(owner, '5151 host 0 notre serve\n')
        yield* Deferred.succeed(release, undefined)
        assert.isTrue(Option.isNone(yield* Fiber.join(first)))
        assert.strictEqual(yield* t.main, base, 'the consumer that lost its lease pushed')
        assert.deepStrictEqual(yield* events(1), ['running batch of 1 on host-a (lane 1) mode=selected'])
        assert.isTrue(yield* fs.exists(path.join(queue, 'push.lane1.lock')), 'it released a push lock that is no longer its own')
        const fresh = yield* lane()
        assert.strictEqual(yield* fresh.probe(Option.getOrThrow(attach).token), 'ended', 'it cleared the gate the new owner follows')
        // The new owner (here the same pid again, so the fixture's pusher is its) re-attaches and lands it once.
        yield* fs.writeFileString(owner, `${consumer} host 0 run\n`)
        yield* fresh.land('selected', [{ seq: 1, branch: 'l-a' }], attach)
        const pushed = yield* t.main
        assert.notStrictEqual(pushed, base)
        assert.deepStrictEqual(yield* events(1), ['running batch of 1 on host-a (lane 1) mode=selected', `pushed (git batch of 1) ${pushed} gate 1m`])
      }),
    ),
  )

  it.live('a restart between the push and the ledger write records the pushed gate once, and a second restart records nothing', () =>
    live(
      Effect.gen(function* () {
        const t = yield* fixture
        const { fs, path, root, queue, gates, git, lander, lane, events, ledger, detached } = t
        yield* t.repositories
        yield* t.gate(scripts.green(t))
        yield* ledger.append(2, 'l-b', 'running', 'batch of 1 on host-a (lane 1) mode=selected')
        // What the dead consumer did: it started the gate, the gate ended, its commit was pushed; then the consumer died.
        const token = `100-${consumer}-1-2`
        const base = LaneGate.attachBase(gates, token)
        yield* fs.writeFileString(path.join(queue, 'push.lane1.lock'), `${token}\thost-a\tl-b \t100\t9999\n`)
        assert.strictEqual(yield* detached.launch(base, `LANDQ_TOKEN=${token} gate l-b `, path.join(root, 'out')), 0)
        assert.strictEqual(yield* detached.follow(base, path.join(root, 'out')), 0)
        yield* git(lander, ['push', '-q', 'origin', '_lander:main'])
        const pushed = yield* t.main
        const fresh = yield* lane()
        assert.strictEqual(yield* fresh.probe(token), 'ended')
        yield* fresh.land('selected', [{ seq: 2, branch: 'l-b' }], Option.some({ token, startedAt: 100 }))
        const once = ['running batch of 1 on host-a (lane 1) mode=selected', `pushed (git batch of 1) ${pushed} gate 1m`]
        assert.deepStrictEqual(yield* events(2), once)
        assert.strictEqual(yield* t.main, pushed)
        // Restarted again before its files were cleared: the lines are recorded, so nothing is recorded twice.
        yield* fs.writeFileString(path.join(queue, 'push.lane1.lock'), `${token}\thost-a\tl-b \t100\t9999\n`)
        yield* (yield* lane()).land('selected', [{ seq: 2, branch: 'l-b' }], Option.some({ token, startedAt: 100 }))
        assert.deepStrictEqual(yield* events(2), once)
      }),
    ),
  )
})
