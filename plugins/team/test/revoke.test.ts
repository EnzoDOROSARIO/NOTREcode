import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Installation, startInstallation } from '@notrecode/federation/node'
import { CurrentInvocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { messagesList, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Exit, Fiber, FileSystem, Option, Path, Queue, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { teamCreate, teamFeed, teamInvite, teamJoin, teamLeave, teamRemove, teamVisibility } from '../src/contracts.ts'
import { makeMembersPlugin } from '@notrecode/members'
import { teamPlugin } from '../src/plugin.ts'

/**
 * A revocation ends the live watches it authorized: the grants a team issues are capabilities, and a stream opened
 * under one keeps running on the host after the capability is gone unless the plugin that granted it cuts the stream.
 * These tests drive two real installations over loopback, open a watch through the host, then remove or leave.
 */

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never passed as an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/** A stream read as one participant: `withInvocation` provides an Effect service, so a stream needs its own. */
const asStream =
  (participant: Participant) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
    Stream.provideService(stream, CurrentInvocation, { participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/** How long a watch may take to end after the revocation: the plugin polls, so this bounds the poll, not the answer. */
const endsWithin = '10 seconds'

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

/** Two installations on loopback, each with its own key and sqlite file, in one repository. */
const installations = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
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

    return { a, b, owner, bob, team: created.roster.team, project }
  })

/** One `team` thread of the shared project on `a`, and its owner-keyed resource id. */
const sharedThread = (world: { readonly a: Installation; readonly owner: Participant; readonly team: string; readonly project: string }) =>
  Effect.gen(function* () {
    const thread = yield* world.a.kernel.invoke(threadsCreate, { title: 'Team plan', project: world.project }).pipe(as(world.owner))
    yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: thread.id, level: 'team' }).pipe(as(world.owner))

    return { thread, resource: `notre://${world.a.did.slice('did:key:'.length)}/thread/${thread.id}` }
  })

/**
 * Opens `messages.watch` on `b` for `a`'s thread, as the teammate, and answers once its first element arrived: the
 * element says the watch is live, so a revocation is never raced by the stream not having opened yet.
 */
const openWatch = (world: { readonly b: Installation; readonly bob: Participant }, resource: string) =>
  Effect.gen(function* () {
    const elements = yield* Queue.unbounded<unknown>()
    const fiber = yield* asStream(world.bob)(world.b.kernel.stream(messagesWatch, { thread: resource })).pipe(
      Stream.tap(element => Queue.offer(elements, element)),
      Stream.runDrain,
      Effect.forkChild,
    )
    // The first element arriving is what says the watch is live; a stream that fails before it never opens, and says why.
    yield* Effect.race(
      Queue.take(elements),
      Fiber.await(fiber).pipe(Effect.flatMap(exit => Effect.die(new Error(`the watch never opened: ${JSON.stringify(exit)}`)))),
    )

    return fiber
  })

/** The watch's own end, or `undefined` when it outlives the bounded wait: a stream that never ends fails the test. */
const endedWithin = (fiber: Fiber.Fiber<void, unknown>) =>
  Effect.map(Fiber.await(fiber).pipe(Effect.timeoutOption(endsWithin)), (ended): Exit.Exit<void, unknown> | undefined =>
    Option.isSome(ended) ? ended.value : undefined,
  )

describe('a revoked team grant ends the watches it authorized', () => {
  // Two installations each bind a loopback port and sign every request with Ed25519 keys, above the 2 s default.
  it.live(
    'a removal ends the removed member’s live watch with a denial',
    () =>
      Effect.gen(function* () {
        const world = yield* installations('notrecode-team-revoke-watch-')
        const { resource } = yield* sharedThread(world)
        yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))
        const watching = yield* openWatch(world, resource)

        yield* world.a.kernel.invoke(teamRemove, { team: world.team, member: world.b.did, confirm: true }).pipe(as(world.owner))

        const ended = yield* endedWithin(watching)
        assert.isDefined(ended, 'the watch of a removed member ends instead of streaming forever')
        assert.isTrue(ended !== undefined && Exit.isFailure(ended), 'and it ends with a refusal, never a clean close')
        assert.include(JSON.stringify(ended), 'OperationDenied', 'the end names the refusal')
        // Two 1-second checks race to end this watch: the federation host rechecks the peer grant and this plugin re-reads
        // its grant rows, so the denial carries whichever one saw the removal first. Both sentences say the grant is gone,
        // and the winner is timing, so pin both instead of the winner.
        assert.match(JSON.stringify(ended), /capability was revoked by the owner|no longer holds this team’s grant/u, 'and why the grant is gone')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'a downgrade to private ends the watch of the thread that left the team',
    () =>
      Effect.gen(function* () {
        const world = yield* installations('notrecode-team-revoke-hide-')
        const { thread, resource } = yield* sharedThread(world)
        yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))
        const watching = yield* openWatch(world, resource)

        yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: thread.id, level: 'private' }).pipe(as(world.owner))

        const ended = yield* endedWithin(watching)
        assert.isDefined(ended, 'hiding a thread ends the watch its grant opened')
        assert.isTrue(ended !== undefined && Exit.isFailure(ended))
        assert.include(JSON.stringify(ended), 'OperationDenied')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'leaving a team revokes every grant the leaving installation issued for it',
    () =>
      Effect.gen(function* () {
        const world = yield* installations('notrecode-team-revoke-leave-')
        yield* world.b.kernel.invoke(teamFeed, {}).pipe(as(world.bob))
        // `b` puts a thread of its own under the team: the grant this installation issues, and the one it must revoke.
        const thread = yield* world.b.kernel.invoke(threadsCreate, { title: 'b plan' }).pipe(as(world.bob))
        yield* world.b.kernel.invoke(teamVisibility, { team: world.team, thread: thread.id, level: 'team' }).pipe(as(world.bob))
        const resource = `notre://${world.b.did.slice('did:key:'.length)}/thread/${thread.id}`
        const ownerFeed = yield* world.a.kernel.invoke(teamFeed, {}).pipe(as(world.owner))
        assert.deepStrictEqual(ownerFeed.problems, [], 'the owner accepts the grant `b` issued')
        assert.isAtLeast(ownerFeed.accepted, 1, 'one signed invitation for the thread `b` shared')
        const readable = yield* world.a.kernel.invoke(messagesList, { thread: resource }).pipe(as(world.owner))
        assert.lengthOf(readable.messages, 0, 'the owner reads the thread `b` shared with the team')

        yield* world.b.kernel.invoke(teamLeave, { team: world.team }).pipe(as(world.bob))

        const after = yield* Effect.exit(world.a.kernel.invoke(messagesList, { thread: resource }).pipe(as(world.owner)))
        assert.isTrue(Exit.isFailure(after), 'leaving revokes the grant `b` issued: the owner’s next read is refused')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
