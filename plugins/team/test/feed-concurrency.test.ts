import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { startInstallation } from '@notrecode/federation/node'
import { makeMembersPlugin } from '@notrecode/members'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Clock, Deferred, Effect, Fiber, FileSystem, Path, Ref, Stream } from 'effect'
import { HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'
import { type TeamFeedProblem, teamCreate, teamFeed, teamInvite, teamJoin, teamVisibility } from '../src/contracts.ts'
import { Feed, feedConcurrency } from '../src/feed.ts'
import { teamPlugin } from '../src/plugin.ts'

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never passed as an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/** One member's problem, in the shape the contract carries. */
const problem = (member: string): TeamFeedProblem => ({ member, url: null, problem: `${member} did not answer`, hint: 'Retry the feed.' })

/** Runs one process and fails the test when it exits non-zero, so setup failures name the command. */
const run = (cwd: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, stdin: 'ignore' }))
        // Drain stdout before waiting on the exit code: a full pipe would block the child.
        const stdout = yield* Stream.decodeText(handle.stdout).pipe(Stream.mkString)
        const exitCode = yield* handle.exitCode

        return { stdout, exitCode: Number(exitCode) }
      }),
    )
    assert.strictEqual(result.exitCode, 0, `${command} ${args.join(' ')}: ${result.stdout}`)
  })

/**
 * Three installations on loopback: `a` owns the team, `b` and `c` join it. `b` reaches `c` through a client that accepts
 * and never answers, so one teammate of the three is wedged with no process to stop and no closed port to refuse.
 */
const hungTeammate = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const c = yield* startInstallation({ databasePath: path.join(directory, 'c.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const b = yield* startInstallation({
      databasePath: path.join(directory, 'b.sqlite'),
      plugins: [makeMembersPlugin(), teamPlugin],
      peerHttpClient: ({ client }) => Effect.succeed(HttpClient.make(request => (request.url.startsWith(c.url) ? Effect.never : client.execute(request)))),
    })
    const project = path.join(directory, 'app')
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
    const owner = yield* a.participant('root')
    const bob = yield* b.participant('bob')
    const eve = yield* c.participant('eve')
    const created = yield* a.kernel.invoke(teamCreate, { project, name: 'Acme app' }).pipe(as(owner))
    const toBob = yield* a.kernel.invoke(teamInvite, { team: created.roster.team }).pipe(as(owner))
    const toEve = yield* a.kernel.invoke(teamInvite, { team: created.roster.team }).pipe(as(owner))
    yield* b.kernel.invoke(teamJoin, { url: a.url, code: toBob.code, name: 'bob' }).pipe(as(bob))
    yield* c.kernel.invoke(teamJoin, { url: a.url, code: toEve.code, name: 'eve' }).pipe(as(eve))
    const thread = yield* a.kernel.invoke(threadsCreate, { title: 'Team plan', project }).pipe(as(owner))
    yield* a.kernel.invoke(teamVisibility, { team: created.roster.team, thread: thread.id, level: 'team' }).pipe(as(owner))

    return { a, b, c, team: created.roster.team, thread, owner, bob, eve }
  })

describe('a bounded team feed', () => {
  /**
   * The whole fan-out is bounded by one member's timeout, not by their sum: the clock is virtual here, so the number the
   * test reads is exactly the time the feed spent waiting. A feed that asked one member after the other would return at
   * three times this.
   */
  it.effect('returns one timeout after a member hangs instead of waiting for it', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const began = yield* Clock.currentTimeMillis
      const fiber = yield* Feed.gather({
        timeoutMs: 3_000,
        asks: [
          { member: 'did:key:a', ask: Effect.andThen(Deferred.succeed(started, undefined), Effect.succeed('a')) },
          { member: 'did:key:b', ask: Effect.never },
          { member: 'did:key:c', ask: Effect.succeed('c') },
        ],
        onTimeout: problem,
      }).pipe(Effect.forkChild)
      // The first ask is in flight, and every ask answering without waiting has answered by now.
      yield* Deferred.await(started)
      yield* TestClock.adjust('3 seconds')
      const answers = yield* Fiber.join(fiber)
      const elapsed = (yield* Clock.currentTimeMillis) - began

      assert.strictEqual(elapsed, 3_000, 'one hung member costs one timeout, not one per member')
      assert.deepStrictEqual(
        answers.problems.map(each => each.member),
        ['did:key:b'],
        'only the member that did not answer is a problem',
      )
      assert.deepStrictEqual(answers.answered, ['a', 'c'])
    }),
  )

  it.effect(`asks at most ${feedConcurrency} members at once`, () =>
    Effect.gen(function* () {
      const members = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
      const release = yield* Deferred.make<void>()
      const entered = yield* Effect.forEach(members, () => Deferred.make<void>())
      const inFlight = yield* Ref.make(0)
      const peak = yield* Ref.make(0)
      const started = yield* Ref.make(0)
      const answers = yield* Feed.gather({
        timeoutMs: 60_000,
        asks: members.map((member, index) => ({
          member: `did:key:${member}`,
          ask: Effect.gen(function* () {
            const live = yield* Ref.updateAndGet(inFlight, held => held + 1)
            yield* Ref.update(peak, highest => Math.max(highest, live))
            yield* Ref.update(started, count => count + 1)
            yield* Deferred.succeed(entered[index]!, undefined)
            // Every member waits on the same gate, so what runs at once is the concurrency and nothing else.
            return yield* Effect.andThen(Deferred.await(release), Effect.succeed(member)).pipe(Effect.ensuring(Ref.update(inFlight, held => held - 1)))
          }),
        })),
        onTimeout: problem,
      }).pipe(Effect.forkChild)

      // The first four slots are taken and held: no fifth member can be asked while they are.
      yield* Effect.forEach(entered.slice(0, feedConcurrency), each => Deferred.await(each))
      assert.strictEqual(yield* Ref.get(inFlight), feedConcurrency)
      assert.strictEqual(yield* Ref.get(started), feedConcurrency, 'the rest wait for a slot')
      yield* Deferred.succeed(release, undefined)
      const answered = yield* Fiber.join(answers)

      assert.deepStrictEqual(answered.answered, members, 'every member is eventually asked, in roster order')
      assert.strictEqual(yield* Ref.get(peak), feedConcurrency)
      assert.strictEqual(yield* Ref.get(started), members.length)
    }),
  )

  it.effect('keeps the problems in roster order, whatever order the members answer in', () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>()
      const entered = yield* Effect.forEach(['a', 'b', 'c', 'd'], () => Deferred.make<void>())
      const ask = (member: string, index: number, answer: Effect.Effect<string, TeamFeedProblem>) => ({
        member: `did:key:${member}`,
        ask: Effect.andThen(Deferred.succeed(entered[index]!, undefined), answer),
      })
      const fiber = yield* Feed.gather({
        timeoutMs: 60_000,
        asks: [
          // The first member answers last, and the third one fails at once: the answer still reads like the roster.
          ask('a', 0, Effect.andThen(Deferred.await(release), Effect.fail(problem('did:key:a')))),
          ask('b', 1, Effect.succeed('b')),
          ask('c', 2, Effect.fail(problem('did:key:c'))),
          ask('d', 3, Effect.succeed('d')),
        ],
        onTimeout: problem,
      }).pipe(Effect.forkChild)
      yield* Effect.forEach(entered, each => Deferred.await(each))
      yield* Deferred.succeed(release, undefined)
      const answers = yield* Fiber.join(fiber)

      assert.deepStrictEqual(
        answers.problems.map(each => each.member),
        ['did:key:a', 'did:key:c'],
        'a member that refused last in time still comes first in the roster',
      )
      assert.deepStrictEqual(answers.answered, ['b', 'd'])
    }),
  )

  // Three installations, three SQLite files and a signed round trip per member: above the 2 s default under load.
  it.live(
    'one wedged teammate is one problem, with the rows of the teammates that answered',
    () =>
      Effect.gen(function* () {
        const world = yield* hungTeammate('notrecode-team-hung-')
        const feed = yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))

        assert.deepStrictEqual(
          feed.rows.map(row => row.title),
          ['Team plan'],
          'the owner’s row arrived while the third member hung',
        )
        assert.deepStrictEqual(
          feed.problems.map(each => each.member),
          [world.c.did],
          'the wedged teammate is named, in roster order, and the owner that answered is not',
        )
        assert.isAtLeast((feed.problems[0]?.hint ?? '').length, 1, 'a problem carries the next step')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
