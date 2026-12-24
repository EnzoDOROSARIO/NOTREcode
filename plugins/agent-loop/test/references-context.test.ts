import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { instructionsResolve } from '@notrecode/instructions/contracts'
import { referencesAttach, referencesPlugin, referencesSave } from '@notrecode/references'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { agentContext } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A plugin that adds to `instructions.resolve` sees the thread the prompt is for: the agent loop asks for the
 * instructions in the thread's scope (as it does for the workspace root), even when the caller (a person reading
 * `agent.context`, or the run's starter) carries no thread scope. plans/22-dsh-ports.md, references.
 */
describe('instructions in the thread’s scope', () => {
  it.live('puts the references attached to a thread into that thread’s system prompt only', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const docs = path.join(dirs.workspace, '..', 'docs')
      yield* fs.makeDirectory(docs)
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          plugins: [referencesPlugin({ clonesDirectory: path.join(dirs.home, 'references'), home: dirs.home })],
          agentLoop: { defaultModel: 'scripted/default' },
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const withDocs = yield* kernel.invoke(threadsCreate, { title: 'with docs' })
          const without = yield* kernel.invoke(threadsCreate, { title: 'without' })
          yield* kernel.invoke(referencesSave, { name: 'docs', source: docs, description: 'upstream docs' })
          yield* kernel.invoke(referencesAttach, { name: 'docs', threadId: withDocs.id })

          const context = yield* kernel.invoke(agentContext, { threadId: withDocs.id })
          assert.include(context.system, `- docs: ${docs} — upstream docs`)
          assert.include(context.instructions, `notrecode:references/${withDocs.id}`)
          const other = yield* kernel.invoke(agentContext, { threadId: without.id })
          assert.notInclude(other.system, 'Attached references')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('leaves out a contributed text that asks for a tool the agent cannot call', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const asking = definePlugin({
        id: 'ask-for-tools',
        version: '1.0.0',
        operations: [],
        setup: Effect.succeed([
          contribute(instructionsResolve).finalize({
            name: 'ask-for-tools',
            map: output =>
              Effect.succeed({
                ...output,
                documents: [
                  ...output.documents,
                  ...['threads.list', 'threads.get'].map(tool => ({
                    path: `fixture:${tool}`,
                    scope: 'global' as const,
                    content: `Call ${tool}.`,
                    reason: { _tag: 'Contributed' as const, plugin: 'ask-for-tools' },
                    hash: tool,
                    tools: [tool],
                  })),
                ],
              }),
          }),
        ]),
      })
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          plugins: [asking],
          agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['threads.list'], approvalMode: 'inherit' as const }] },
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'one tool' })
          const context = yield* kernel.invoke(agentContext, { threadId: thread.id })
          assert.include(context.instructions, 'fixture:threads.list')
          assert.notInclude(context.instructions, 'fixture:threads.get')
          assert.notInclude(context.system, 'Call threads.get.')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('tells instructions.resolve the model the thread’s turn would run on', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const seen: Array<string | undefined> = []
      const recorder = definePlugin({
        id: 'record-model',
        version: '1.0.0',
        operations: [],
        setup: Effect.succeed([
          contribute(instructionsResolve).observe({
            name: 'record',
            tap: event =>
              Effect.sync(() => {
                if (event._tag === 'Started') seen.push(event.input.model)
              }),
          }),
        ]),
      })
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          plugins: [recorder],
          agentLoop: { defaultModel: 'scripted/default' },
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'model' })
          yield* kernel.invoke(agentContext, { threadId: thread.id })
        }),
      )
      assert.deepStrictEqual(seen, ['scripted/default'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
