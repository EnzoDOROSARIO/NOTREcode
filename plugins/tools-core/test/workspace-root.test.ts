import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { toolsPlugins } from '../src/tools-entry.ts'
import { Cause, Effect, Exit } from 'effect'
import { fsRead, fsWrite, shellRun, workspaceRoot } from '../src/contracts.ts'
import { agentIn, workspace } from './harness.ts'

/**
 * A thread's workspace root (the JJ workspace a workspace plugin contributes, or the folder a thread started in) is what
 * every file and shell tool resolves against: never the server process's cwd and never the installation root when the
 * thread has its own folder.
 */
describe('workspace root of a thread', () => {
  it.live('projectless tools isolate two projects and explain how to fix a folderless thread', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([toolsPlugins({})[0]!]).pipe(Effect.provide(NodeServices.layer))
      const { fs, path } = yield* workspace()
      yield* Effect.forEach(
        ['alpha', 'beta'],
        thread =>
          Effect.gen(function* () {
            const project = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
            yield* fs.writeFileString(path.join(project, 'marker'), thread)
            const as = withInvocation(agentIn(thread, project))
            assert.strictEqual((yield* kernel.invoke(fsRead, { path: 'marker' }).pipe(as)).content, `1: ${thread}`)
            const shell = yield* kernel.invoke(shellRun, { command: 'pwd -P; /bin/cat marker' }).pipe(as)
            assert.deepInclude(shell, { _tag: 'Completed', stdout: `${project}\n${thread}` })
          }),
        { concurrency: 2 },
      )
      const failed = yield* Effect.exit(kernel.invoke(fsRead, { path: 'marker' }).pipe(withInvocation(agentIn('third'))))
      assert.isTrue(Exit.isFailure(failed))
      if (Exit.isFailure(failed)) assert.include(String(Cause.squash(failed.cause)), 'set-project')
    }),
  )

  it.live(
    'fs.read, fs.write and shell.run resolve in the thread workspace root, not the installation root or the server cwd',
    () =>
      Effect.gen(function* () {
        const install = yield* workspace({ files: { 'only-server.txt': 'server\n' } })
        const threadRoot = yield* install.fs.makeTempDirectoryScoped({ prefix: 'tools-core-thread-ws-' })
        const realThreadRoot = yield* install.fs.realPath(threadRoot)
        yield* install.fs.writeFileString(install.path.join(threadRoot, 'only-thread.txt'), 'thread\n')
        const perThread = definePlugin({
          id: 'per-thread-root',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(workspaceRoot).impl({
              name: 'per-thread',
              strength: 'normal',
              run: () => Effect.succeed({ root: threadRoot }),
            }),
          ]),
        })
        const { kernel, root } = yield* workspace({ root: install.root, plugins: [perThread], files: { 'only-server.txt': 'server\n' } })
        const as = withInvocation(agentIn('thread-ws'))

        assert.strictEqual((yield* kernel.invoke(workspaceRoot, {}).pipe(as)).root, threadRoot)
        assert.strictEqual((yield* kernel.invoke(fsRead, { path: 'only-thread.txt' }).pipe(as)).content, '1: thread')
        assert.strictEqual((yield* Effect.flip(kernel.invoke(fsRead, { path: 'only-server.txt' }).pipe(as)))._tag, 'FileNotFound')
        assert.strictEqual((yield* Effect.flip(kernel.invoke(fsRead, { path: '../only-server.txt' }).pipe(as)))._tag, 'PathOutsideWorkspace')

        yield* kernel.invoke(fsWrite, { path: 'made-by-thread.txt', content: 'written\n' }).pipe(as)
        assert.isTrue(yield* install.fs.exists(install.path.join(threadRoot, 'made-by-thread.txt')))
        assert.isFalse(yield* install.fs.exists(install.path.join(root, 'made-by-thread.txt')))

        const shell = yield* kernel.invoke(shellRun, { command: 'pwd -P; /bin/cat only-thread.txt' }).pipe(as)
        assert.isTrue(shell._tag === 'Completed')
        if (shell._tag !== 'Completed') return
        assert.strictEqual(shell.status, 'exited')
        assert.strictEqual(shell.exitCode, 0)
        assert.strictEqual(shell.stdout, `${realThreadRoot}\nthread\n`)
      }),
    20_000,
  )
})
