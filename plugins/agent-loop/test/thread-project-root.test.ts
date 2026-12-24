import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { threadsCreate } from '@notrecode/threads/contracts'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { agentContext } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A thread started in a folder that is no jj checkout (a git repository, a plain folder) works in that folder, whoever
 * asks for its root (2026-12-13: an external CLI turn ran in the server's folder and `agent.context` read the server's
 * AGENTS.md). An external turn asks in the thread's scope alone; a person reading `agent.context` asks with no scope, or
 * scoped to another project. Every one of them must get the thread's folder.
 */
describe('a thread’s recorded folder is its root', () => {
  it.live('answers workspace.root and agent.context from the folder the thread records', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const folder = yield* fs.realPath(path.join(dirs.workspace, '..'))
      const project = path.join(folder, 'project')
      yield* fs.makeDirectory(project)
      yield* fs.writeFileString(path.join(dirs.workspace, 'AGENTS.md'), 'server rules\n')
      yield* fs.writeFileString(path.join(project, 'AGENTS.md'), 'project rules\n')
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, agentLoop: { defaultModel: 'scripted/default' }, turns: [] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'in a git repo', project })
          assert.strictEqual(thread.project, project)

          // As an external turn asks: the agent, in the thread's scope only.
          const asTurn = withInvocation(agent('claude-code', { scope: { thread: thread.id }, correlationId: 'turn-1' }))
          assert.strictEqual((yield* kernel.invoke(workspaceRoot, {}).pipe(asTurn)).root, project)
          // A caller scoped to another project still gets the thread's own folder.
          const elsewhere = withInvocation(human('local', { scope: { project: dirs.workspace, thread: thread.id }, correlationId: 'other' }))
          assert.strictEqual((yield* kernel.invoke(workspaceRoot, {}).pipe(elsewhere)).root, project)

          // As `agent.context` is read: no scope at all.
          const context = yield* kernel.invoke(agentContext, { threadId: thread.id })
          // The thread's own file, never the server's; the second entry is the workstream plugin's, which every thread gets.
          assert.deepStrictEqual(context.instructions, [path.join(project, 'AGENTS.md'), 'notrecode:workstream'])
          assert.include(context.system, 'project rules')
          assert.notInclude(context.system, 'server rules')

          // A call outside any thread keeps the installation's own root.
          assert.strictEqual((yield* kernel.invoke(workspaceRoot, {})).root, dirs.workspace)

          // A folder deleted since stays the root, so the tools refuse there instead of working in the server's folder.
          yield* fs.remove(project, { recursive: true })
          assert.strictEqual((yield* kernel.invoke(workspaceRoot, {}).pipe(asTurn)).root, project)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
