import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { processesList, processesShutdown } from '@notrecode/processes/contracts'
import { processesPlugin, processesSupervisorPlugin } from '@notrecode/processes'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer } from 'effect'
import { projectScriptsRun, projectScriptsStop } from '../src/contracts.ts'
import { makeProjectScriptsPlugin } from '@notrecode/project-scripts'

/**
 * A script run under the real process supervisor (additions A4): pressing it twice keeps one process, and Stop stops it.
 * A scratch installation home per run, shut down whether the body passed or not (golden rules 13 and 18). Live clock: the
 * supervisor's own waits are real time, as in the processes plugin's system tests.
 */
describe('a project script under the supervisor', () => {
  it.live(
    'runs once however often it is pressed, and stops',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'project-scripts-home-' })
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'project-scripts-cwd-' })
        const command = `'${globalThis.process.execPath}' -e 'setInterval(() => {}, 1000)'`
        // The thread's workspace is the run's cwd: tools-core's `workspace.root`, here the scratch folder.
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          toolsCorePlugin(),
          makeProjectScriptsPlugin({ scripts: [{ id: 'dev', name: 'Dev server', command }] }),
        ]).pipe(Effect.provide(Layer.mergeAll(Workspace.layer(cwd), ShellJobs.layer)))
        yield* Effect.addFinalizer(() => kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore))
        const first = yield* kernel.invoke(projectScriptsRun, { id: 'dev' })
        const second = yield* kernel.invoke(projectScriptsRun, { id: 'dev' })
        assert.strictEqual(first.process.name, 'script:dev')
        assert.isTrue(first.process.cwd.endsWith(cwd.split('/').at(-1) ?? cwd), 'it runs in the workspace (canonical paths may differ in their prefix)')
        assert.strictEqual(second.process.pid, first.process.pid, 'the second press returns the running process')
        assert.strictEqual((yield* kernel.invoke(processesList, {})).filter(process => process.name === 'script:dev').length, 1)
        const stopped = yield* kernel.invoke(projectScriptsStop, { id: 'dev' })
        assert.notStrictEqual(stopped.process.status, 'running')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The supervisor is a real detached process: starting it and its child takes seconds on a loaded machine.
    30_000,
  )
})
