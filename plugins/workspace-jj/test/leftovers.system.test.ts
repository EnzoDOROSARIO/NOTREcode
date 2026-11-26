import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { leftoversPlugin } from '@maocode/leftovers'
import { leftoversList, leftoversRemove } from '@maocode/leftovers/contracts'
import { threadsArchive, threadsCreate, threadsPurge } from '@maocode/threads/contracts'
import { threadsPlugin } from '@maocode/threads'
import { toolsCorePlugin } from '@maocode/tools-core'
import { Effect, FileSystem, Path } from 'effect'
import { workspacesCreate } from '../src/contracts.ts'
import { workspaceJjPlugin } from '../src/index.ts'
import { asThread, initRepo, services } from './harness.ts'

/** The absolute path of an installed binary, found on `PATH` without spawning a shell (`test/harness.ts` does the same). */
const executable = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const directory of (globalThis.process.env.PATH ?? '').split(':')) {
      if (directory.length === 0) continue
      const candidate = path.join(directory, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return yield* Effect.die(new Error(`${name} is not installed on PATH`))
  }).pipe(Effect.provide(services))

/** JJ has no identity on a fresh machine: the children get one explicitly instead of touching the user's config. */
const environment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/** Threads and workspaces in one kernel, plus the leftovers plugin that fans out over kind `workspace`. */
const kernelWith = (options: { readonly jj?: string } = {}) =>
  Effect.gen(function* () {
    const jj = options.jj ?? (yield* executable('jj'))
    const git = yield* executable('git')
    return yield* makeKernel([
      threadsPlugin,
      workspaceJjPlugin({ command: jj, git: { command: git }, environment }),
      toolsCorePlugin(),
      leftoversPlugin({ kinds: ['workspace', 'jj-workspace'] }),
    ])
  }).pipe(Effect.provide(services))

/** Creates the thread, provisions its workspace and archives it, so the workspace is a leftover. */
const archivedWorkspace = (kernel: KernelShape, project: string, title: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title, project })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project }).pipe(withInvocation(asThread(thread.id)))
    yield* kernel.invoke(threadsArchive, { thread: thread.id })
    return { thread, workspace }
  })

describe.concurrent('leftovers kind workspace', () => {
  it.live(
    'lists the workspace of an archived thread past the grace period, removes it through workspaces.remove, and lists a purged thread’s at once',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* kernelWith()
        const fs = yield* FileSystem.FileSystem

        const archived = yield* archivedWorkspace(kernel, root, 'archived thread')
        // Archived just now: inside the 7-day grace period, so not a leftover yet.
        assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['workspace'] })).items, [])

        const purged = yield* archivedWorkspace(kernel, root, 'purged thread')
        yield* kernel.invoke(threadsPurge, { threads: [purged.thread.id], confirm: true })

        const active = yield* kernel.invoke(threadsCreate, { title: 'active thread', project: root })
        yield* kernel.invoke(workspacesCreate, { thread: active.id, project: root }).pipe(withInvocation(asThread(active.id)))

        // A purged thread has no archivedAt: it is a leftover regardless of age. An active thread never is.
        const byAge = yield* kernel.invoke(leftoversList, { kinds: ['workspace'] })
        assert.deepStrictEqual(
          byAge.items.map(entry => [entry.id, entry.removable]),
          [[`workspace:${purged.thread.id}`, true]],
        )

        const all = yield* kernel.invoke(leftoversList, { kinds: ['workspace'], olderThanDays: 0 })
        assert.deepStrictEqual(
          all.items.map(entry => entry.id),
          [`workspace:${archived.thread.id}`, `workspace:${purged.thread.id}`],
        )

        const removed = yield* kernel.invoke(leftoversRemove, {
          ids: all.items.map(entry => entry.id),
          confirm: true,
          olderThanDays: 0,
        })
        assert.deepStrictEqual(removed.outcomes, [
          { id: `workspace:${archived.thread.id}`, removed: true, message: 'Workspace forgotten and its folder deleted.' },
          { id: `workspace:${purged.thread.id}`, removed: true, message: 'Workspace forgotten and its folder deleted.' },
        ])
        assert.isFalse(yield* fs.exists(archived.workspace.path))
        assert.isFalse(yield* fs.exists(purged.workspace.path))
        assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['workspace'], olderThanDays: 0 })).items, [])
      }).pipe(Effect.provide(services)),
    30_000,
  )
})

/**
 * The real `jj` behind a shell script that injects one fault while `<dir>/mode` names it: `fail-log` makes every
 * `jj log` fail (the read of what a workspace holds), `bad-date` replaces the `@` timestamp `jj workspace list` prints.
 */
const faultyJj = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const real = yield* executable('jj')
  const sh = yield* executable('sh')
  const sed = yield* executable('sed')
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-faulty-jj-' })
  const command = path.join(directory, 'jj')
  const mode = path.join(directory, 'mode')
  yield* fs.writeFileString(
    command,
    [
      `#!${sh}`,
      `mode=$(cat '${mode}' 2>/dev/null)`,
      `if [ "$mode" = fail-log ] && [ "$1" = log ]; then echo 'injected: jj log failed' >&2; exit 1; fi`,
      `if [ "$mode" = bad-date ] && [ "$1" = workspace ] && [ "$2" = list ]; then '${real}' "$@" | '${sed}' 's/\x1f[^\x1f]*$/\x1fnot-a-date/'; exit 0; fi`,
      `exec '${real}' "$@"`,
      '',
    ].join('\n'),
  )
  yield* fs.chmod(command, 0o755)
  return { command, inject: (fault: 'fail-log' | 'bad-date') => fs.writeFileString(mode, fault) }
})

/** An agent workspace as `tooling/agent-workspace` creates it: a worktree beside the project, off `main`. */
const addAgentWorkspace = (jj: Effect.Success<typeof initRepo>['jj'], root: string, name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const owner = path.join(root, '..', `${path.basename(root)}-threads`)
    yield* fs.makeDirectory(owner, { recursive: true })
    const directory = path.join(owner, name)
    yield* jj.text(['workspace', 'add', '--name', name, '--revision', 'main', directory], { cwd: root })
    return directory
  })

describe.concurrent('leftovers kind jj-workspace fails closed', () => {
  it.live(
    'a workspace whose folder holds an edit jj has not recorded yet is not removable, and removal leaves the edit in place',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* kernelWith()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* kernel.invoke(workspacesCreate, { thread: 't-known', project: root })
        const unsaved = yield* addAgentWorkspace(jj, root, 'agent-unsaved')
        // Written by an editor, never seen by `jj`: the workspace's `@` is still recorded as empty.
        yield* fs.writeFileString(path.join(unsaved, 'draft.txt'), 'unsaved work\n')

        const listed = yield* kernel.invoke(leftoversList, { kinds: ['jj-workspace'], olderThanDays: 0 })
        assert.deepStrictEqual(
          listed.items.map(entry => [entry.title, entry.removable]),
          [['agent-unsaved', false]],
        )
        const removed = yield* kernel.invoke(leftoversRemove, { ids: listed.items.map(entry => entry.id), confirm: true, olderThanDays: 0 })
        assert.isFalse(removed.outcomes[0]?.removed)
        assert.strictEqual(yield* fs.readFileString(path.join(unsaved, 'draft.txt')), 'unsaved work\n')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a workspace whose name the revset parser would reject unquoted still has its held work read, so it is blocked',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* kernelWith()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* kernel.invoke(workspacesCreate, { thread: 't-known', project: root })
        const odd = yield* addAgentWorkspace(jj, root, 'agent old')
        yield* fs.writeFileString(path.join(odd, 'work.txt'), 'unlanded\n')
        yield* jj.text(['describe', '-m', 'unlanded work'], { cwd: odd })

        const listed = yield* kernel.invoke(leftoversList, { kinds: ['jj-workspace'], olderThanDays: 0 })
        assert.deepStrictEqual(
          listed.items.map(entry => [entry.title, entry.removable]),
          [['agent old', false]],
        )
        assert.include(listed.items[0]?.detail ?? '', 'unlanded work')
        yield* kernel.invoke(leftoversRemove, { ids: listed.items.map(entry => entry.id), confirm: true, olderThanDays: 0 })
        assert.isTrue(yield* fs.exists(path.join(odd, 'work.txt')))
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a failed read of what a workspace holds is a blocker with the reason, and removal deletes nothing',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const faulty = yield* faultyJj
        const kernel = yield* kernelWith({ jj: faulty.command })
        const fs = yield* FileSystem.FileSystem
        yield* kernel.invoke(workspacesCreate, { thread: 't-known', project: root })
        const clean = yield* addAgentWorkspace(jj, root, 'agent-clean')
        yield* faulty.inject('fail-log')

        const listed = yield* kernel.invoke(leftoversList, { kinds: ['jj-workspace'], olderThanDays: 0 })
        assert.deepStrictEqual(
          listed.items.map(entry => [entry.title, entry.removable]),
          [['agent-clean', false]],
        )
        assert.include(listed.items[0]?.blocker ?? '', 'injected: jj log failed')
        const removed = yield* kernel.invoke(leftoversRemove, { ids: listed.items.map(entry => entry.id), confirm: true, olderThanDays: 0 })
        assert.isFalse(removed.outcomes[0]?.removed)
        assert.isTrue(yield* fs.exists(clean))
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'a workspace whose `@` time cannot be parsed is not stale',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const faulty = yield* faultyJj
        const kernel = yield* kernelWith({ jj: faulty.command })
        yield* kernel.invoke(workspacesCreate, { thread: 't-known', project: root })
        yield* addAgentWorkspace(jj, root, 'agent-fresh')
        yield* faulty.inject('bad-date')

        assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['jj-workspace'] })).items, [])
      }).pipe(Effect.provide(services)),
    30_000,
  )
})

describe.concurrent('leftovers kind jj-workspace', () => {
  it.live(
    'lists a clean agent workspace older than the threshold and removes it, while one holding an undescribed change is listed with a blocker and survives',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const kernel = yield* kernelWith()
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The kind only scans projects this installation already knows, so record one thread workspace in the repository.
        yield* kernel.invoke(workspacesCreate, { thread: 't-known', project: root })

        /** An agent workspace as `tooling/agent-workspace` creates it: a worktree beside the project, off `main`. */
        const agentWorkspace = (name: string) =>
          Effect.gen(function* () {
            const owner = path.join(root, '..', `${path.basename(root)}-threads`)
            yield* fs.makeDirectory(owner, { recursive: true })
            const directory = path.join(owner, name)
            yield* jj.text(['workspace', 'add', '--name', name, '--revision', 'main', directory], { cwd: root })
            return directory
          })

        const clean = yield* agentWorkspace('agent-clean')
        const holding = yield* agentWorkspace('agent-holding')
        // One described, non-empty change in the workspace: nothing but its `@` keeps it, so forgetting it would lose work.
        yield* fs.writeFileString(path.join(holding, 'work.txt'), 'unlanded\n')
        yield* jj.text(['describe', '-m', 'unlanded work'], { cwd: holding })

        // Both are fresh, so the default grace period keeps them out of the list.
        assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['jj-workspace'] })).items, [])

        // The clean workspace's folder is gone; the holding one is older than the threshold once the grace period is 0.
        yield* fs.remove(clean, { recursive: true, force: true })
        const listed = yield* kernel.invoke(leftoversList, { kinds: ['jj-workspace'], olderThanDays: 0 })
        assert.deepStrictEqual(
          listed.items.map(entry => [entry.title, entry.removable]),
          [
            ['agent-clean', true],
            ['agent-holding', false],
          ],
        )
        const blocked = listed.items.find(entry => entry.title === 'agent-holding')
        assert.include(blocked?.blocker ?? '', 'Land those changes')
        assert.include(blocked?.detail ?? '', 'unlanded work')

        const removed = yield* kernel.invoke(leftoversRemove, {
          ids: listed.items.map(entry => entry.id),
          confirm: true,
          olderThanDays: 0,
        })
        assert.deepStrictEqual(
          removed.outcomes.map(outcome => [outcome.id.includes('agent-clean'), outcome.removed]),
          [
            [true, true],
            [false, false],
          ],
        )
        assert.include(removed.outcomes[1]?.message ?? '', 'Land those changes')
        // Its folder was deleted by the test, so the reap forgot the workspace and had no folder left to delete.
        assert.strictEqual(removed.outcomes[0]?.message, 'Workspace forgotten.')
        assert.isTrue(yield* fs.exists(holding), 'a workspace holding unlanded work is never removed')
        // The clean workspace was forgotten, so `jj workspace list` no longer knows it.
        assert.notInclude(yield* jj.text(['workspace', 'list'], { cwd: root }), 'agent-clean')
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
