import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsPlugin } from '@notrecode/threads'
import { anchorRevision, MessageAnchor, messageAnchorKind, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Path, Schema } from 'effect'
import { WorkspaceNotFound, workspacesCreate, workspacesRevision, workspacesStartThread } from '../src/contracts.ts'
import { vcsPaths } from '../src/vcs-contracts.ts'
import { asThread, autoWorkspaceKernel, initGitRepo, initRepo, services, workspaceKernel } from './harness.ts'

/** The one key a message carries, or none. */
const keysOf = (message: { readonly parts: ReadonlyArray<{ readonly _tag: string; readonly kind?: string; readonly data?: unknown }> }) =>
  message.parts.flatMap(part => {
    if (part._tag !== 'Extension' || part.kind !== messageAnchorKind) return []
    const anchor = Schema.decodeUnknownSync(MessageAnchor)(part.data)
    return 'key' in anchor ? [anchor.key] : []
  })

/** A plugin that stands between a message and jj's answer about the workspace's revision. */
const beforeRevision = (wait: Effect.Effect<void, WorkspaceNotFound>) =>
  definePlugin({
    id: 'before-revision',
    version: '1.0.0',
    operations: [],
    setup: Effect.succeed([contribute(workspacesRevision).around({ name: 'before-revision', wrap: next => input => Effect.andThen(wait, next(input)) })]),
  })

/** A thread with a jj workspace, in a kernel whose revision reads go through `wait`. */
const threadBehind = (wait: Effect.Effect<void, WorkspaceNotFound>) =>
  Effect.gen(function* () {
    const { root } = yield* initRepo
    const kernel = yield* workspaceKernel({ plugins: [threadsPlugin, beforeRevision(wait)] })
    const thread = (yield* kernel.invoke(threadsCreate, { title: 'Anchored' })).id
    yield* kernel.invoke(workspacesCreate, { thread, project: root })

    return { kernel, thread }
  })

const asAgent = (thread: string) => withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread }, correlationId: `agent-${thread}` })

/**
 * Owner, 2026-12-15: a file an answer names opens as the answer saw it. The answer carries the revision its thread's jj
 * workspace was at as it was posted (`workspace.anchor`), read through a real `jj` against a temporary repository, and is shown
 * without waiting for that read (2026-12-24: 0.4 to 2.3 s on a busy repository).
 */
describe('an agent message carries the revision it was written against', () => {
  it.live(
    'jj: an answer naming a file is stamped with the working copy it saw, edits included; a person, or an answer naming no file, is not',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = yield* initRepo
        const kernel = yield* autoWorkspaceKernel(repo.root)
        const started = yield* kernel.invoke(workspacesStartThread, { title: 'Anchored', project: repo.root, base: 'main' })
        const thread = started.thread.id
        yield* fs.writeFileString(path.join(started.workspace.path, 'notes.md'), 'from the turn\n')

        yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'Look at `notes.md`.' }] }).pipe(withInvocation(asThread(thread)))
        yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'Wrote `notes.md` and [the readme](README.md).' }] }).pipe(asAgent(thread))
        yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'Done.' }] }).pipe(asAgent(thread))

        // What the timeline asks for the answer, by thread and key: the commit it was written against.
        const listed = yield* kernel.invoke(messagesList, { thread })
        const revision = anchorRevision.of(listed.messages.flatMap(keysOf)[0] ?? '')
        const read = yield* kernel.invoke(vcsPaths, { thread, revision, paths: ['notes.md', 'README.md', 'later.md'] })
        assert.deepStrictEqual(read.present, ['notes.md', 'README.md'])
        const commitId = yield* repo.jj.text(['log', '--no-graph', '-r', `${started.workspace.name}@`, '-T', 'commit_id'], {
          cwd: repo.root,
        })
        assert.strictEqual(read.commitId, commitId, 'the revision kept for the answer is the working copy it saw')
        const keys = listed.messages.map(keysOf)
        assert.deepStrictEqual(
          keys.map(of => of.length),
          [0, 1, 0],
        )
        const files = yield* repo.jj.text(['file', 'list', '-r', commitId, '--ignore-working-copy'], { cwd: repo.root })
        assert.include(files, 'notes.md', 'the stamped commit holds the file written before the answer')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'an answer is stored and readable while jj is still reading, and its files open at the revision once jj answered',
    () =>
      Effect.gen(function* () {
        const answered = yield* Deferred.make<void>()
        const { kernel, thread } = yield* threadBehind(Deferred.await(answered))
        // A message that waited for jj would never return here: nothing lets jj answer before the next lines.
        yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'Look at `README.md`.' }] }).pipe(asAgent(thread))
        const listed = yield* kernel.invoke(messagesList, { thread })
        const [key = ''] = listed.messages.flatMap(keysOf)
        assert.notStrictEqual(key, '')

        const reading = yield* Effect.forkChild(kernel.invoke(vcsPaths, { thread, revision: anchorRevision.of(key), paths: ['README.md'] }))
        yield* Deferred.succeed(answered, undefined)
        const read = yield* Fiber.join(reading)
        assert.deepStrictEqual(read.present, ['README.md'])
        assert.strictEqual(read.commitId, (yield* kernel.invoke(workspacesRevision, { thread })).commitId)
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'an answer stays posted when its revision cannot be read, and the page is told there is none',
    () =>
      Effect.gen(function* () {
        const { kernel, thread } = yield* threadBehind(Effect.fail(new WorkspaceNotFound({ thread: 'gone', hint: 'none' })))
        yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'Look at `README.md`.' }] }).pipe(asAgent(thread))
        const listed = yield* kernel.invoke(messagesList, { thread })
        const [key = ''] = listed.messages.flatMap(keysOf)
        assert.lengthOf(listed.messages, 1)
        const refused = yield* Effect.flip(kernel.invoke(vcsPaths, { thread, revision: anchorRevision.of(key), paths: ['README.md'] }))
        assert.strictEqual(refused._tag, 'VcsRevisionNotFound')
      }).pipe(Effect.provide(services)),
    60_000,
  )

  it.live(
    'git: an answer is not stamped, since HEAD leaves out the uncommitted edits it describes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-anchor-' })
        const repo = yield* initGitRepo(path.join(scratch, 'repo'))
        const kernel = yield* autoWorkspaceKernel(repo.root)
        const started = yield* kernel.invoke(workspacesStartThread, { title: 'Git', project: repo.root, base: 'main' })
        const thread = started.thread.id

        yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'See `README.md`.' }] }).pipe(asAgent(thread))

        const listed = yield* kernel.invoke(messagesList, { thread })
        assert.isFalse(listed.messages.some(message => message.parts.some(part => part._tag === 'Extension' && part.kind === messageAnchorKind)))
      }).pipe(Effect.provide(services)),
    60_000,
  )
})
