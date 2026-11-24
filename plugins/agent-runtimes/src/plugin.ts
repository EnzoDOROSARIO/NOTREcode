import { type AgentInfo, AgentLoopFailure, AgentNotFound, agentInterrupt, agentRun, agentsGet, agentsList, NothingToRun } from '@maocode/agent-loop'
import { contribute, CurrentInvocation, definePlugin, Kernel } from '@maocode/kernel'
import { runKind, runsCancel, runsGet, runsList, runsStart, type RunSummary } from '@maocode/runs'
import { ThreadArchived, threadsGet } from '@maocode/threads/contracts'
import { ChildProcessSpawner } from 'effect/process'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Effect, Option, Schema, Semaphore } from 'effect'
import {
  claudeCodeProtocolId,
  type ExternalAgentDefinition,
  ExternalAgentDefinition as ExternalAgentDefinitionSchema,
  externalTurnKindOf,
  ExternalTurnInput,
  ExternalTurnOutput,
} from './contracts.ts'
import { ExternalThreadHistory } from './history.ts'
import { protocolOf } from './protocols.ts'
import { externalTurnBody } from './turn.ts'

const activeStates = ['queued', 'running', 'waitingApproval', 'paused'] as const
const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

const runsFailure = (error: { readonly _tag: string }) =>
  new AgentLoopFailure({ message: `runs failed: ${error._tag}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })

const decodeTurnInput = Schema.decodeUnknownOption(ExternalTurnInput)

/** After this agent started a run for the thread, a later call joins it instead of spawning a second CLI. */
const activeRun = (threadId: string, agent: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel
      .invoke(runsList, { kind: externalTurnKindOf(agent), threadId, states: [...activeStates], limit: 10 })
      .pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
    for (const run of runs) {
      const detail = yield* kernel.invoke(runsGet, { runId: run.runId }).pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
      const input = decodeTurnInput(detail.input)
      if (input._tag === 'Some' && input.value.agent === agent) return run
    }
    return null
  })

const binaryOf = (definition: ExternalAgentDefinition) => {
  if (definition.binary !== undefined) return definition.binary
  return definition.protocol === claudeCodeProtocolId ? 'claude' : 'codex'
}

const infoOf = (definition: ExternalAgentDefinition): AgentInfo => ({
  id: definition.id,
  description: definition.description,
  model: definition.model ?? null,
  systemPrompt: '',
  // The CLI runs its own tools; maocode offers it none, and includes no maocode prompt.
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 50,
  isDefault: false,
})

/**
 * The generic external-agent runtime: one `agent.run` impl for `definition.id`, its own `agent.external.<id>` run kind, an
 * `agents.list`/`agents.get` entry, and an `agent.interrupt` that kills the CLI's process group. The two built-ins
 * (`claudeCodeRuntime`, `codexRuntime`) only choose the protocol, id and defaults.
 */
export const externalAgentPlugin = (options: ExternalAgentDefinition) =>
  definePlugin({
    id: `agent-runtimes-${options.id}`,
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const definition = yield* Schema.decodeUnknownEffect(ExternalAgentDefinitionSchema)(options)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const forkScope = yield* Effect.scope
      const protocol = protocolOf(definition.protocol)
      const binary = binaryOf(definition)
      const args = definition.args ?? []
      /** How to stop each CLI this process started, by run. */
      const kills = new Map<string, Effect.Effect<void>>()
      const locks = new Map<string, Semaphore.Semaphore>()
      const lockFor = (threadId: string) => {
        const lock = locks.get(threadId) ?? Semaphore.makeUnsafe(1)
        locks.set(threadId, lock)
        return lock
      }
      const info = infoOf(definition)
      const kind = externalTurnKindOf(definition.id)
      const body = externalTurnBody({
        binary,
        args,
        protocol,
        model: definition.model,
        accountAttempts: definition.accountAttempts ?? 3,
        spawner,
        register: (runId, kill) => {
          kills.set(runId, kill)
        },
        unregister: runId => {
          kills.delete(runId)
        },
      })

      const start = (input: typeof agentRun.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          if (input.agent !== definition.id)
            return yield* new AgentNotFound({
              agent: input.agent ?? 'default',
              known: [definition.id],
              hint: `Call agent.run with agent: "${definition.id}", or load the runtime that serves that agent.`,
            })
          const caller = yield* CurrentInvocation
          if (Option.isNone(yield* Effect.option(kernel.operation(workspaceRoot.id))))
            return yield* new AgentLoopFailure({
              message: 'workspace.root is not registered, so there is no directory to run the external agent in',
              hint: 'Load a workspace plugin (workspace-jj or tools-core) before calling agent.run.',
            })
          const thread = yield* kernel.invoke(threadsGet, { thread: input.threadId })
          if (thread.archivedAt !== null)
            return yield* new ThreadArchived({ thread: thread.id, hint: 'Unarchive the thread with threads.unarchive, then retry.' })
          const claimed = yield* lockFor(thread.id).withPermit(
            Effect.gen(function* () {
              const running = yield* activeRun(thread.id, definition.id)
              if (running !== null) return { _tag: 'Joined' as const, run: running }
              const messages = yield* ExternalThreadHistory.messages(thread.id)
              const after = ExternalThreadHistory.lastOwnSeq(messages, definition.id)
              const through = ExternalThreadHistory.pendingThrough(messages, { after, agent: definition.id })
              if (through === null)
                return yield* new NothingToRun({
                  thread: thread.id,
                  hint: 'Post a message with messages.send (or agent.steer), then call agent.run.',
                })
              const session = definition.resume === false ? null : ExternalThreadHistory.session(messages, definition.id)
              return {
                _tag: 'Claimed' as const,
                runId: crypto.randomUUID(),
                after,
                through,
                session,
              }
            }),
          )
          if (claimed._tag === 'Joined') return { runId: claimed.run.runId, started: false, state: claimed.run.state }
          const turn: typeof ExternalTurnInput.Type = {
            threadId: thread.id,
            agent: definition.id,
            user: { id: caller.participant.id, kind: caller.participant.kind },
            after: claimed.after,
            through: claimed.through,
            sessionId: claimed.session?.sessionId ?? null,
            sessionAccount: claimed.session?.account ?? null,
          }
          const startRun = kernel
            .invoke(runsStart, { kind, input: turn, threadId: thread.id, runId: claimed.runId })
            .pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
          if (input.wait !== true) {
            yield* Effect.forkIn(
              startRun.pipe(Effect.catchCause(cause => Effect.logWarning('external agent turn failed outside its run; inspect it with runs.get', cause))),
              forkScope,
            )
            return { runId: claimed.runId, started: true, state: 'queued' as const }
          }
          const run: RunSummary = yield* startRun
          return { runId: run.runId, started: true, state: run.state }
        })

      return [
        ...runKind({
          kind,
          description: 'One external agent CLI turn on a thread: spawn the CLI in the workspace, post its output, record its usage.',
          input: ExternalTurnInput,
          output: ExternalTurnOutput,
          run: body,
        }),
        contribute(agentRun).impl({
          name: definition.id,
          strength: 'normal',
          match: { keys: [definition.id] },
          run: start,
        }),
        contribute(agentsList).finalize({
          name: definition.id,
          map: agents => Effect.succeed(agents.some(agent => agent.id === definition.id) ? agents : [...agents, info]),
        }),
        contribute(agentsGet).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input => (input.id === definition.id ? Effect.succeed(info) : next(input)),
        }),
        // The native interrupt expects an `agent.turn`; this one handles external turns without replacing it.
        contribute(agentInterrupt).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const detail = yield* kernel
                .invoke(runsGet, { runId: input.runId })
                .pipe(Effect.catchTag(runErrorTags, error => (error._tag === 'RunNotFound' ? Effect.succeed(null) : Effect.fail(runsFailure(error)))))
              // Only this agent's runs: another external runtime (or the native loop) handles its own.
              if (detail === null || detail.kind !== kind) return yield* next(input)
              // Record the cancel first: a CLI killed before the signal is journaled could reach the settle boundary
              // and complete the run before the cancel is seen.
              const cancelled = yield* kernel
                .invoke(runsCancel, input.reason === undefined ? { runId: input.runId } : { runId: input.runId, reason: input.reason })
                .pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
              const kill = kills.get(input.runId)
              if (kill !== undefined) yield* kill
              return { runId: input.runId, state: cancelled.run.state }
            }),
        }),
      ]
    }),
  })
