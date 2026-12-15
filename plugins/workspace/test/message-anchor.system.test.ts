import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { messageAnchorKind, messagesList, messagesSend } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesStartThread } from '../src/contracts.ts'
import { asThread, autoWorkspaceKernel, initGitRepo, initRepo, services } from './harness.ts'

const asAgent = (thread: string) => withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread }, correlationId: `agent-${thread}` })

/**
 * Owner, 2026-12-15: a file an answer names opens as the answer saw it. The answer carries the revision its thread's jj
 * workspace was at as it was posted (`workspace.anchor`), read through a real `jj` against a temporary repository.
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

        const [changeId = '', commitId = ''] = (yield* repo.jj.text(
          ['log', '--no-graph', '-r', `${started.workspace.name}@`, '-T', 'change_id ++ " " ++ commit_id'],
          {
            cwd: repo.root,
          },
        )).split(' ')
        const listed = yield* kernel.invoke(messagesList, { thread })
        const anchors = listed.messages.map(message =>
          message.parts.flatMap(part => (part._tag === 'Extension' && part.kind === messageAnchorKind ? [part.data] : [])),
        )
        assert.deepStrictEqual(anchors, [[], [{ changeId, commitId }], []])
        const files = yield* repo.jj.text(['file', 'list', '-r', commitId, '--ignore-working-copy'], { cwd: repo.root })
        assert.include(files, 'notes.md', 'the stamped commit holds the file written before the answer')

        // What the timeline asks for the answer, by thread and revision: the exact commit, the change as its fallback.
        const later = yield* kernel.invokeEncoded('vcs.paths', { thread, revision: commitId, fallback: changeId, paths: ['notes.md', 'README.md', 'later.md'] })
        assert.deepInclude(later, { commitId, present: ['notes.md', 'README.md'] })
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
