import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Installation, startInstallation } from '@notrecode/federation/node'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { presenceLeave, presencePlugin, presenceWatch } from '@notrecode/presence'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TeamFeedRow, teamCreate, teamFeed, teamInvite, teamJoin, teamVisibility } from '../src/contracts.ts'
import { Feed } from '../src/feed.ts'
import { Presence } from '../src/presence.ts'
import { makeMembersPlugin } from '@notrecode/members'
import { teamPlugin } from '../src/plugin.ts'

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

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
    return result.stdout
  })

/** Three installations on loopback: `a` owns the team and hosts its threads, `b` and `c` are members, `a` serves presence. */
const world = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin, presencePlugin] })
    const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const c = yield* startInstallation({ databasePath: path.join(directory, 'c.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const project = path.join(directory, 'app')
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
    const owner = yield* a.participant('root')
    /** Two people on the installation that hosts the team: the owner, and a teammate who joined a row in its web UI. */
    const teammate = yield* a.participant('bea')
    const bob = yield* b.participant('bob')
    const eve = yield* c.participant('eve')
    const created = yield* a.kernel.invoke(teamCreate, { project, name: 'Acme app' }).pipe(as(owner))
    // One code per joiner: an invite is single use, so a second member needs a second one.
    const forBob = yield* a.kernel.invoke(teamInvite, { team: created.roster.team }).pipe(as(owner))
    yield* b.kernel.invoke(teamJoin, { url: a.url, code: forBob.code, name: 'bob' }).pipe(as(bob))
    const forEve = yield* a.kernel.invoke(teamInvite, { team: created.roster.team }).pipe(as(owner))
    yield* c.kernel.invoke(teamJoin, { url: a.url, code: forEve.code, name: 'eve' }).pipe(as(eve))
    const thread = yield* a.kernel.invoke(threadsCreate, { title: 'Team plan', project }).pipe(as(owner))
    yield* a.kernel.invoke(teamVisibility, { team: created.roster.team, thread: thread.id, level: 'team' }).pipe(as(owner))
    // A member caches the roster it saw; a second joiner reaches the others on their own next feed, so warm `b`.
    yield* b.kernel.invoke(teamFeed, {}).pipe(as(bob))

    const resource = `notre://${a.did.slice('did:key:'.length)}/thread/${thread.id}`
    return { a, b, c, owner, teammate, bob, eve, team: created.roster.team, thread: thread.id, resource }
  })

/** The feed row `c` reads about the thread `a` hosts. */
const rowOnC = (started: { readonly c: Installation; readonly eve: Participant; readonly resource: string }) =>
  Effect.gen(function* () {
    const feed = yield* started.c.kernel.invoke(teamFeed, {}).pipe(as(started.eve))

    const row = feed.rows.find(each => each.thread === started.resource)
    assert.isDefined(row, 'the shared thread is in the teammate’s feed')
    return { row: row!, problems: feed.problems }
  })

describe('team feed presence', () => {
  it('counts the people watching, never who they are', () => {
    assert.deepStrictEqual(Presence.count({ watchers: [] }), { watchers: 0, attended: false })
    // A person, the same person from a second tab, a stale lease and an agent run: one person is there.
    assert.deepStrictEqual(
      Presence.count({
        watchers: [
          { participant: 'bea', kind: 'human', stale: false },
          { participant: 'bea', kind: 'human', stale: false },
          { participant: 'cy', kind: 'human', stale: true },
          { participant: 'run:r1', kind: 'agent', stale: false },
        ],
      }),
      { watchers: 1, attended: true },
      'a run is the row’s `run`, and a stale lease is a person who left',
    )
    // A run alone, and a service: an audience of agents is still nobody there.
    assert.deepStrictEqual(Presence.count({ watchers: [{ participant: 'run:r1', kind: 'agent', stale: false }] }), {
      watchers: 0,
      attended: false,
    })
  })

  it('puts the count on the row, and says nobody watches when presence is not served', () => {
    const thread = {
      id: 't1',
      title: 'Team plan',
      project: '/work/app',
      createdBy: { id: 'alice', kind: 'human', installation: null },
      createdAt: 1,
      updatedAt: 2,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    } as const
    const visible = [{ thread, resource: 'notre://o/thread/t1', level: 'team' } as const]
    // What presence counts, not what the redactor does: the title goes through unchanged here.
    const redact = (text: string) => text
    const withCount = Feed.rows({
      team: 'notre://o/team/1',
      repoKey: 'github.com/acme/app',
      owner: 'alice',
      visible,
      attendance: new Map([['t1', { watchers: 2, attended: true }]]),
      redact,
    })
    assert.deepStrictEqual(
      withCount.map(row => [row.watchers, row.attended]),
      [[2, true]],
    )
    const withoutCount = Feed.rows({ team: 'notre://o/team/1', repoKey: 'github.com/acme/app', owner: 'alice', visible, redact })
    assert.deepStrictEqual(
      withoutCount.map(row => [row.watchers, row.attended]),
      [[0, false]],
    )
    // A member still on an older version answers a row with no count: it decodes as nobody watching, not as a broken row.
    const older = Schema.decodeUnknownSync(TeamFeedRow)({
      team: 'notre://z6MkruYa5z43FDShVWT3tFpLXbQKasKDze6sXjCjXiXX3WEa/team/1',
      thread: 'notre://z6MkruYa5z43FDShVWT3tFpLXbQKasKDze6sXjCjXiXX3WEa/thread/t1',
      title: 'Team plan',
      project: 'github.com/acme/app',
      owner: 'alice',
      level: 'team',
      updatedAt: 2,
      run: null,
    })
    assert.deepStrictEqual([older.watchers, older.attended], [0, false])
  })

  // Three installations each bind a loopback port and sign every request with Ed25519 keys: above the 2 s default under load.
  it.live(
    'a teammate watching the thread shows as a count on every member’s feed',
    () =>
      Effect.gen(function* () {
        const started = yield* world('notrecode-team-feed-presence-')
        const quiet = yield* rowOnC(started)
        assert.deepStrictEqual({ watchers: quiet.row.watchers, attended: quiet.row.attended }, { watchers: 0, attended: false }, 'nobody has it open')

        // The teammate opens the row on the installation that hosts it, which is where a presence lease lives.
        const watched = yield* started.a.kernel.invoke(presenceWatch, { thread: started.thread, via: 'web', session: 'bea-laptop' }).pipe(as(started.teammate))
        assert.isAtLeast(watched.watching, 1)

        const seen = yield* rowOnC(started)
        assert.deepStrictEqual({ watchers: seen.row.watchers, attended: seen.row.attended }, { watchers: 1, attended: true })
        assert.notInclude(JSON.stringify(seen.row), started.teammate.id, 'a feed row carries a count, never the participant')
        assert.notInclude(JSON.stringify(seen.row), 'bea-laptop', 'and never a session or a device name')

        // Leaving ends it at once, on every feed: the count is the host’s live presence, not a stored number.
        yield* started.a.kernel.invoke(presenceLeave, { thread: started.thread, session: 'bea-laptop' }).pipe(as(started.teammate))
        const after = yield* rowOnC(started)
        assert.deepStrictEqual({ watchers: after.row.watchers, attended: after.row.attended }, { watchers: 0, attended: false })
        assert.deepStrictEqual(after.problems, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
