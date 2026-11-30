import { contributeUi } from '@maocode/docklayout/contracts'
import { serveUiFolder } from '@maocode/docklayout/serve-ui'
import { contribute, CurrentInvocation, definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage'
import { Clock, Effect, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { AgentPlanOptions, NoThread, operations, type PlanView, todosGet, todosWrite } from './contracts.ts'
import { PlanProgress, type PlanWrite } from './progress.ts'
import { makePlanStore, migrations } from './store.ts'

const exposures = exposeTools({
  name: 'agent-plan',
  entries: [
    {
      _tag: 'Tool',
      operation: todosGet.id,
      cli: { flags: { threadId: 'thread' } },
      render: {
        _tag: 'Text',
        lines: [
          '{label}[[ · updated {updatedAt|time}]]',
          {
            each: 'steps',
            lines: ['{status|map:completed=[x],in_progress=[>],pending=[ ]} {content}[[ ({elapsedMs} ms)]]'],
            empty: 'no plan yet for this thread.',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: todosWrite.id,
      cli: { flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: ['{label} ({total} steps, {completed} done)'] },
    },
  ],
})

/** The `ui/` folder next to `src/`, served to the page through `ui.module`. */
const uiRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.resolve(yield* path.fromFileUrl(new URL('..', import.meta.url)))
})

/**
 * Plans per thread over SQLite, plus the pinned-step chip in the thread header (an Effect UI module under `ui/`). Setup
 * needs the entry point's `SqlClient` and `Path`.
 */
export const agentPlanPlugin = (options: AgentPlanOptions = {}) =>
  definePlugin({
    id: 'agent-plan',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(AgentPlanOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'agent-plan', migrations })
      const store = makePlanStore(sql, settings.historyLimit ?? 200)
      const timing = settings.stepTiming ?? true

      const threadOf = (input: { readonly threadId?: string }) =>
        Effect.gen(function* () {
          if (input.threadId !== undefined) return input.threadId
          const thread = (yield* CurrentInvocation).scope.thread
          if (thread !== undefined) return thread
          return yield* new NoThread({ message: 'no thread given', hint: 'Pass --thread <id> (threadId); only a call made inside a thread defaults to it.' })
        })

      const viewOf = (threadId: string, writes: ReadonlyArray<PlanWrite>, count: number, now: number): PlanView => {
        const latest = writes.at(-1)
        const plan = PlanProgress.progress(latest?.todos ?? [], timing ? PlanProgress.lineage(writes, writes.length - 1) : [])
        return {
          threadId,
          writes: count,
          updatedAt: latest?.time ?? null,
          label: PlanProgress.label(plan),
          total: plan.total,
          completed: plan.completed,
          current: plan.current,
          done: plan.done,
          steps: plan.steps.map(step => ({ ...step, elapsedMs: timing ? PlanProgress.elapsed(step, now) : null })),
        }
      }
      const read = (threadId: string) =>
        Effect.gen(function* () {
          const writes = yield* store.recent(threadId)
          return viewOf(threadId, writes, yield* store.count(threadId), yield* Clock.currentTimeMillis)
        })

      const ui =
        settings.pinnedStep === false
          ? []
          : [
              yield* serveUiFolder({ plugin: 'agent-plan', root: yield* uiRoot }),
              contributeUi({
                plugin: 'agent-plan',
                entries: [
                  {
                    _tag: 'SlotItem',
                    plugin: 'agent-plan',
                    slot: 'thread.header.actions',
                    id: 'agent-plan.pinned-step',
                    title: 'Plan',
                    source: { _tag: 'Module', path: 'ui/pinned-step.js', version: 2 },
                  },
                ],
              }),
            ]

      return [
        contribute(todosWrite).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const threadId = yield* threadOf(input)
              yield* store.append(threadId, { time: yield* Clock.currentTimeMillis, todos: input.todos })
              return yield* read(threadId)
            }).pipe(Effect.withSpan('plan write', { attributes: { steps: input.todos.length } })),
        }),
        contribute(todosGet).impl({ name: 'sqlite', strength: 'default', run: input => Effect.flatMap(threadOf(input), read) }),
        whenLoaded(exposures),
        ...ui,
      ]
    }),
  })
