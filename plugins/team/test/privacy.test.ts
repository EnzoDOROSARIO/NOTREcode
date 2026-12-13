import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { peersAsk } from '@notrecode/federation/contracts'
import { type Installation, startInstallation } from '@notrecode/federation/node'
import { makeRedactor } from '@notrecode/federation/redaction'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Exit, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TeamFeedRow, teamComments, teamCreate, teamFeed, teamInvite, teamJoin, teamPeerFeed, teamVisibility } from '../src/contracts.ts'
import { teamPlugin } from '../src/plugin.ts'

/**
 * What a teammate never sees. The seeds are what a shared row could carry by accident — a credential in a title and in a
 * tool output, a private sibling thread, the local project path — and every answer a teammate can get must omit them:
 * `team.feed` (whose rows every member serves, this installation's included) and the raw `team.peer.feed` answer.
 *
 * The title is asserted on this installation's own feed, and once more against an owner whose federation redaction is
 * switched off: what a teammate reads must be redacted by the projection, never by the transport.
 */

/** A credential-shaped value: the federation redactor knows this shape, so a title carrying it must come back redacted. */
const secret = 'sk-ant-api03-notARealKeyJustAProof0123456789'

/** The title as a teammate may read it once it has gone through the federation redactor. */
const sharedTitle = `Rotate ${secret} before the release`
const redactedTitle = 'Rotate [redacted:anthropic-key] before the release'

const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

const text = (value: string) => ({ _tag: 'Text' as const, text: value })

const toolOutput = (output: string) => ({
  _tag: 'ToolResult' as const,
  callId: 'call-1',
  tool: 'shell',
  output: { stdout: output, exitCode: 0 },
  isError: false,
})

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
 * The owner installation and one joined teammate sharing one repository identity on loopback. `redaction: false` turns
 * federation's own redaction off on the owner, so an answer that reaches the teammate unredacted can only be the
 * projection's fault.
 */
const installations = (options: { readonly prefix: string; readonly redaction: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: options.prefix })
    const federation = options.redaction ? undefined : { redaction: { enabled: false } }
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin], federation })
    const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const project = path.join(directory, 'app')
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
    const owner = yield* a.participant('root')
    const bob = yield* b.participant('bob')
    const created = yield* a.kernel.invoke(teamCreate, { project, name: 'Acme app' }).pipe(as(owner))
    const invited = yield* a.kernel.invoke(teamInvite, { team: created.roster.team }).pipe(as(owner))
    yield* b.kernel.invoke(teamJoin, { url: a.url, code: invited.code, name: 'bob' }).pipe(as(bob))

    return { a, b, project, owner, bob, team: created.roster.team }
  })

/** One `team` thread on the owner, its title carrying the credential, plus a private sibling thread nobody may see. */
const threadsOf = (world: { readonly a: Installation; readonly owner: Participant; readonly project: string; readonly team: string }) =>
  Effect.gen(function* () {
    const shared = yield* world.a.kernel.invoke(threadsCreate, { title: sharedTitle, project: world.project }).pipe(as(world.owner))
    const hidden = yield* world.a.kernel.invoke(threadsCreate, { title: `Private: paste ${secret} here`, project: world.project }).pipe(as(world.owner))
    yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: shared.id, level: 'team' }).pipe(as(world.owner))

    return { shared, hidden, resource: `notre://${world.a.did.slice('did:key:'.length)}/thread/${shared.id}` }
  })

describe('what a teammate never sees', () => {
  // Two installations bind a loopback port and sign every request with Ed25519 keys: above the 2 s default under load.
  it.live(
    'a feed row is the enumerated fields with a redacted title, and no seed reaches a teammate',
    () =>
      Effect.gen(function* () {
        const world = yield* installations({ prefix: 'notrecode-team-privacy-', redaction: true })
        const { shared, hidden, resource } = yield* threadsOf(world)
        yield* world.a.kernel
          .invoke(messagesSend, {
            thread: shared.id,
            parts: [text('Please rotate the key'), toolOutput(`export ANTHROPIC_API_KEY=${secret}`)],
          })
          .pipe(as(world.owner))

        // This installation's own feed is the projection every teammate reads: the title is already redacted here.
        const own = yield* world.a.kernel.invoke(teamFeed, {}).pipe(as(world.owner))
        assert.deepStrictEqual(
          own.rows.map(row => row.title),
          [redactedTitle],
          'the row this installation serves carries the redacted title, not the raw one',
        )

        // The same row after a teammate joined: every member's rows, this installation's included, newest first.
        const feed = yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))
        assert.deepStrictEqual(feed.problems, [])
        assert.lengthOf(feed.rows, 1, 'the private sibling thread never appears')
        const row = feed.rows[0]
        assert.isDefined(row)
        assert.deepStrictEqual(
          Object.keys(row ?? {}).sort(),
          ['attended', 'level', 'owner', 'project', 'run', 'team', 'thread', 'title', 'updatedAt', 'watchers'],
          'a row is the enumerated fields and nothing else',
        )
        assert.strictEqual(row?.thread, resource)
        assert.strictEqual(row?.title, redactedTitle)
        assert.strictEqual(row?.project, 'github.com/acme/app', 'the shared repository key stands in for the local path')
        assert.notInclude(JSON.stringify(feed), secret)
        assert.notInclude(JSON.stringify(feed), world.project, 'never the local path')
        assert.notInclude(JSON.stringify(feed), 'Private:')

        // The raw answer the owner serves through the signed peer channel, decoded as its own contract.
        const answer = yield* world.b.kernel.invoke(peersAsk, { url: world.a.url, operation: teamPeerFeed.id, input: { team: world.team } })
        const served = yield* Schema.decodeUnknownEffect(Schema.Struct({ rows: Schema.Array(TeamFeedRow) }))(answer)
        assert.deepStrictEqual(
          served.rows.map(each => each.title),
          [redactedTitle],
          'the peer answer carries the redacted title too',
        )
        assert.strictEqual(JSON.stringify(answer).includes(secret), false)
        assert.notInclude(JSON.stringify(answer), world.project)
        assert.notInclude(JSON.stringify(answer), 'Private:')

        // A teammate reads the thread through its grant: the credential never crosses, the words around it do.
        const transcript = yield* world.b.kernel.invoke(messagesList, { thread: resource }).pipe(as(world.bob))
        const wire = JSON.stringify(transcript)
        assert.include(wire, 'Please rotate the key')
        assert.notInclude(wire, secret, 'a tool output is redacted before it leaves its owner')
        assert.notInclude(wire, world.project)

        const comments = yield* world.b.kernel.invoke(teamComments, { thread: resource }).pipe(as(world.bob))
        assert.deepStrictEqual(comments.comments, [])
        assert.notInclude(JSON.stringify(comments), secret)
        assert.notInclude(JSON.stringify(comments), 'Private:')
        assert.notInclude(JSON.stringify(hidden), resource, 'the private sibling thread keeps its own id to itself')

        // The expectation above is the redactor's own answer, so a shape the redactor does not know would fail here.
        const redacted = makeRedactor(undefined).pipe(Effect.map(redactor => redactor.text(sharedTitle).text))
        assert.strictEqual(yield* redacted, redactedTitle)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a teammate reads the redacted title even when the owner turned federation redaction off',
    () =>
      Effect.gen(function* () {
        const world = yield* installations({ prefix: 'notrecode-team-privacy-unredacted-', redaction: false })
        const { resource } = yield* threadsOf(world)

        // Nothing redacts an answer on the way out of this owner, so the feed projection is the only thing standing.
        const feed = yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))
        assert.deepStrictEqual(feed.problems, [])
        assert.deepStrictEqual(
          feed.rows.map(row => [row.thread, row.title]),
          [[resource, redactedTitle]],
        )
        assert.notInclude(JSON.stringify(feed), secret)

        // The owner's own read is where the seed lives: the boundary is the projection, not the seed's absence.
        const own = yield* world.a.kernel.invoke(teamFeed, {}).pipe(as(world.owner))
        assert.deepStrictEqual(
          own.rows.map(row => row.title),
          [redactedTitle],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'the drafts, the memory and the runs of an installation are never reachable from a teammate',
    () =>
      Effect.gen(function* () {
        const world = yield* installations({ prefix: 'notrecode-team-privacy-boundary-', redaction: true })
        const { resource } = yield* threadsOf(world)
        yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))

        // Drafts, memory and the run list are this installation's own state: none of them is on the peer allowlist.
        for (const operation of ['drafts.list', 'drafts.get', 'memory.list', 'memory.search', 'runs.list']) {
          const refused = yield* Effect.exit(world.b.kernel.invoke(peersAsk, { url: world.a.url, operation, input: {} }))
          assert.isTrue(Exit.isFailure(refused), `${operation} is not reachable from a teammate`)
          assert.include(JSON.stringify(refused), 'not federated')
        }

        // A row names a run by id and state only, and this installation has no runs plugin, so there is no run to name.
        const feed = yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))
        assert.deepStrictEqual(
          feed.rows.map(row => [row.thread, row.run]),
          [[resource, null]],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
