import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { threadsCreate } from '@notrecode/threads/contracts'
import { workspacesCreate, workspacesSnapshot } from '@notrecode/workspace-jj/contracts'
import { Effect, FileSystem, Option } from 'effect'
import { TeamFailure, teamResolve } from '../src/contracts.ts'
import { Resolve } from '../src/resolve.ts'
import { asThread, initRepo, makeTeamKernel, services } from './harness.ts'

describe('team.resolve', () => {
  it.live(
    'thread-of reads the commit trailer back to its local thread, and a notrecode link needs no project',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { root } = yield* initRepo
        const { kernel, did } = yield* makeTeamKernel({ workspaces: true })
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Thread work', project: root }).pipe(withInvocation(asThread('alice')))
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: root })
        yield* fs.writeFileString(`${workspace.path}/work.txt`, 'thread work\n')
        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: thread.id, message: 'thread work' })

        const resource = `notre://${did.slice('did:key:'.length)}/thread/${thread.id}`
        const byCommit = yield* kernel.invoke(teamResolve, { ref: snapshot.changeId, project: root })
        assert.strictEqual(byCommit.thread, resource)
        assert.strictEqual(byCommit.access, 'local')
        assert.strictEqual(byCommit.title, 'Thread work')
        assert.isNull(byCommit.hint)

        // `notre open` needs no project: the link names the owner and the thread by itself.
        const byLink = yield* kernel.invoke(teamResolve, { ref: resource })
        assert.strictEqual(byLink.access, 'local')
        assert.strictEqual(byLink.title, 'Thread work')

        // A served UI URL embeds the same id, percent-encoded.
        const byUrl = yield* kernel.invoke(teamResolve, { ref: `https://notre.example.test/threads/${encodeURIComponent(resource)}` })
        assert.strictEqual(byUrl.thread, resource)
        assert.strictEqual(byUrl.access, 'local')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'an unknown commit is refused with the command that checks it',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const { kernel } = yield* makeTeamKernel()
        const refused = yield* Effect.flip(kernel.invoke(teamResolve, { ref: 'deadbeefdeadbeef', project: root }))
        assert.instanceOf(refused, TeamFailure)
        if (!(refused instanceof TeamFailure)) return assert.fail('a resolution failure is a TeamFailure')
        assert.strictEqual(refused.reason, 'not-found')
        assert.include(refused.hint, 'jj log -r deadbeefdeadbeef')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a commit without the trailer says how to get one, and a malformed one is invalid',
    () =>
      Effect.gen(function* () {
        const repo = yield* initRepo
        const { kernel } = yield* makeTeamKernel()
        const commitId = Effect.map(repo.text(['log', '--no-graph', '-r', '@', '-T', 'commit_id']), id => id.trim())

        yield* repo.text(['describe', '-m', 'made by hand'])
        const missing = yield* Effect.flip(kernel.invoke(teamResolve, { ref: yield* commitId, project: repo.root }))
        if (!(missing instanceof TeamFailure)) return assert.fail('a resolution failure is a TeamFailure')
        assert.strictEqual(missing.reason, 'not-found')
        assert.include(missing.message, 'carries no Notrecode-Thread trailer')
        assert.include(missing.hint, 'team.commitTrailers')

        yield* repo.text(['describe', '-m', 'bad link\n\nNotrecode-Thread: not-a-link'])
        const malformed = yield* Effect.flip(kernel.invoke(teamResolve, { ref: yield* commitId, project: repo.root }))
        if (!(malformed instanceof TeamFailure)) return assert.fail('a resolution failure is a TeamFailure')
        assert.strictEqual(malformed.reason, 'invalid')
        assert.include(malformed.message, 'not-a-link')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a foreign link without federation answers none with the reason, never a storage error',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* makeTeamKernel()
        const foreign = 'notre://z6Mkowner/thread/elsewhere'
        const resolved = yield* kernel.invoke(teamResolve, { ref: foreign })
        assert.strictEqual(resolved.thread, foreign)
        assert.strictEqual(resolved.access, 'none')
        assert.isNull(resolved.title)
        assert.include(resolved.hint, 'federation')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it('link parsing takes the thread form only, and the trailer is the last line under the key', () => {
    const owner = 'notre://z6Mkowner/thread/t1'
    assert.strictEqual(Option.getOrNull(Resolve.linkOf(owner)), owner)
    assert.strictEqual(Option.getOrNull(Resolve.linkOf(`https://x.test/threads/${encodeURIComponent(owner)}?tab=1`)), owner)
    // A served URL that carries no thread id, a malformed percent-encoding and a bare branch name are not links.
    assert.isTrue(Option.isNone(Resolve.linkOf('https://x.test/threads/not-a-thread')))
    assert.isTrue(Option.isNone(Resolve.linkOf('https://x.test/threads/%E0%A4%A')))
    assert.isTrue(Option.isNone(Resolve.linkOf('main')))

    assert.strictEqual(Option.getOrNull(Resolve.trailerOf('body\n\nNotrecode-Thread: notre://k/thread/t1\n')), 'notre://k/thread/t1')
    assert.isTrue(Option.isNone(Resolve.trailerOf('body only')))
    assert.isTrue(Option.isNone(Resolve.trailerOf('Notrecode-Thread:\n')))
  })
})
