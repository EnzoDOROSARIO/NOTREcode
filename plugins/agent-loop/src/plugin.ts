import { claimApprovalIssuer, contribute, CurrentInvocation, definePlugin, isUnaryOperation, Kernel, Verdict } from '@maocode/kernel'
import { runKind, runsApprove, runsCancel, runsGet, runsList, runsStart, type RunSummary } from '@maocode/runs'
import { messagesSend, threadsGet } from '@maocode/threads/contracts'
import { EventBuses, EventTopic } from '@maocode/events-bus'
import { Deferred, Effect, Option, Schema, Semaphore, Stream } from 'effect'
import { compactThread } from './compaction.ts'
import { assemblePrompt, threadMessages } from './context.ts'
import {
  AgentEvent,
  agentContext,
  agentEvents,
  type AgentInfo,
  agentInterrupt,
  AgentLoopFailure,
  AgentLoopSettings,
  AgentRunNotFound,
  agentRun,
  agentsGet,
  agentSteer,
  agentsList,
  agentTools,
  type AgentToolset,
  contextCompact,
  NothingToRun,
  operations,
  turnRunKind,
} from './contracts.ts'
import { Conversation } from './history.ts'
import { type ResolvedAgent, resolveSettings } from './settings.ts'
import { ThreadSettings } from './thread-settings.ts'
import { toolsFor } from './default-tools.ts'
import { DeferredTools } from './deferred.ts'
import { toolNameOf } from './tools.ts'
import { makeSteering } from './steering.ts'
import { hasPending, turnBody, TurnInput, TurnOutput } from './turn.ts'

/** Partial turn updates on the event bus: every process sharing the bus backend sees them. */
export const agentEventsTopic = EventTopic.make({ name: 'agent.events', schema: AgentEvent })

const activeStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const
const decodeTurnInput = Schema.decodeUnknownEffect(Schema.toCodecJson(TurnInput))
const decodeTurnOutput = Schema.decodeUnknownEffect(Schema.toCodecJson(TurnOutput))

const runsFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new AgentLoopFailure({ message: `${error._tag}: ${error.message}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })

const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

/**
 * The native agent loop: the first implementation of `agent.run`. A turn is a durable `agent.turn` run whose body calls
 * `models.invoke`, runs tool calls as kernel operations and repeats; it registers the run kind, the agent operations,
 * the default `context.compact` and a guard that keeps agents from approving their own runs.
 */
export const agentLoopPlugin = (options: AgentLoopSettings = {}) =>
  definePlugin({
    id: 'agent-loop',
    version: '0.2.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = resolveSettings(yield* Schema.decodeUnknownEffect(AgentLoopSettings)(options))
      const bus = yield* EventBuses.resolve()
      const forkScope = yield* Effect.scope
      const aborts = new Map<string, Deferred.Deferred<void>>()
      /** Turns this process started and whose follow-up check has not finished, by thread. */
      const active = new Map<string, string>()
      const locks = new Map<string, Semaphore.Semaphore>()
      const lockFor = (threadId: string) => {
        const lock = locks.get(threadId) ?? Semaphore.makeUnsafe(1)
        locks.set(threadId, lock)
        return lock
      }

      const publish = (event: AgentEvent) => bus.publish(agentEventsTopic, event)
      const steering = makeSteering(publish)
      const approvals = Option.getOrUndefined(yield* claimApprovalIssuer)
      const body = turnBody({
        settings,
        approvals,
        publish,
        steering,
        registerAbort: runId =>
          Effect.map(Deferred.make<void>(), deferred => {
            aborts.set(runId, deferred)
            return deferred
          }),
        unregisterAbort: runId => Effect.sync(() => aborts.delete(runId)),
      })

      const lastOwnSeq = (threadId: string, agent: ResolvedAgent) =>
        Effect.map(threadMessages(threadId), messages =>
          messages.reduce(
            (max, message) =>
              message.author.kind === 'agent' && message.author.id === agent.participantId && Conversation.markerOf(message) === undefined
                ? Math.max(max, message.seq)
                : max,
            0,
          ),
        )

      const runningTurn = (threadId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const local = active.get(threadId)
          if (local !== undefined) {
            // Claimed but not created yet reads as queued; one that already ended no longer holds the thread.
            const state = yield* kernel.invoke(runsGet, { runId: local }).pipe(
              Effect.map(run => run.state),
              Effect.catchTag('RunNotFound', () => Effect.succeed<RunSummary['state']>('queued')),
            )
            if (activeStates.some(candidate => candidate === state)) return Option.some({ runId: local, state })
          }
          const runs = yield* kernel.invoke(runsList, { kind: turnRunKind, threadId, states: [...activeStates], limit: 1 })
          return Option.map(Option.fromNullishOr(runs[0]), run => ({ runId: run.runId, state: run.state }))
        })

      /** After a turn completes: start the next one when messages arrived that it did not see, else release the thread. */
      const continueOrRelease = (threadId: string, run: RunSummary, agent: ResolvedAgent) =>
        lockFor(threadId).withPermit(
          Effect.gen(function* () {
            const kernel = yield* Kernel
            if (run.state === 'completed') {
              const detail = yield* kernel.invoke(runsGet, { runId: run.runId })
              const output = yield* decodeTurnOutput(detail.output)
              if (yield* hasPending({ threadId, seenThrough: output.seenThrough, selfId: agent.participantId })) {
                const next = crypto.randomUUID()
                active.set(threadId, next)
                return Option.some(next)
              }
            }
            active.delete(threadId)
            return Option.none<string>()
          }),
        )

      const follow = (input: { readonly runId: string; readonly turn: TurnInput; readonly agent: ResolvedAgent }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          let runId = input.runId
          while (true) {
            const run = yield* kernel.invoke(runsStart, { kind: turnRunKind, input: input.turn, threadId: input.turn.threadId, runId })
            const next = yield* continueOrRelease(input.turn.threadId, run, input.agent)
            if (Option.isNone(next)) return
            runId = next.value
          }
        }).pipe(
          Effect.onExit(() => Effect.sync(() => active.delete(input.turn.threadId))),
          Effect.catchCause(cause => Effect.logWarning('agent turn failed outside its run; inspect it with runs.get', cause)),
        )

      const startTurn = (input: typeof agentRun.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const caller = yield* CurrentInvocation
          // A thread's own agent and model (`config.set --thread`) apply unless the caller names one.
          const overrides = yield* ThreadSettings.overrides(input.threadId)
          const agent = yield* settings.agent(input.agent ?? Option.getOrUndefined(overrides.agent))
          const model = yield* settings.modelFor(agent, input.model ?? Option.getOrUndefined(overrides.model))
          const thread = yield* kernel.invoke(threadsGet, { thread: input.threadId })
          const claimed = yield* lockFor(thread.id).withPermit(
            Effect.gen(function* () {
              const running = yield* runningTurn(thread.id)
              if (Option.isSome(running)) return { _tag: 'Joined' as const, ...running.value }
              const since = yield* lastOwnSeq(thread.id, agent)
              if (!(yield* hasPending({ threadId: thread.id, seenThrough: since, selfId: agent.participantId })))
                return yield* new NothingToRun({ thread: thread.id, hint: 'Post a message with messages.send (or agent.steer), then call agent.run.' })
              const runId = crypto.randomUUID()
              active.set(thread.id, runId)
              return { _tag: 'Claimed' as const, runId }
            }),
          )
          if (claimed._tag === 'Joined') return { runId: claimed.runId, started: false, state: claimed.state }
          const turn: TurnInput = {
            threadId: thread.id,
            agent: agent.id,
            model,
            user: { id: caller.participant.id, kind: caller.participant.kind },
            project: thread.project,
          }
          if (input.wait !== true) {
            yield* Effect.forkIn(follow({ runId: claimed.runId, turn, agent }), forkScope)
            return { runId: claimed.runId, started: true, state: 'queued' as const }
          }
          const run = yield* kernel
            .invoke(runsStart, { kind: turnRunKind, input: turn, threadId: thread.id, runId: claimed.runId })
            .pipe(Effect.ensuring(Effect.sync(() => active.delete(thread.id))))
          return { runId: run.runId, started: true, state: run.state }
        }).pipe(Effect.catchTag(runErrorTags, runsFailure))

      const loadTurn = (runId: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const detail = yield* kernel.invoke(runsGet, { runId })
          if (detail.kind !== turnRunKind)
            return yield* new AgentRunNotFound({ runId, hint: `run ${runId} is a ${detail.kind} run, not an agent turn; use runs.* for it` })
          return { detail, turn: yield* decodeTurnInput(detail.input) }
        }).pipe(
          Effect.catchTag('RunNotFound', () => Effect.fail(new AgentRunNotFound({ runId, hint: 'List agent turns with runs.list { kind: "agent.turn" }.' }))),
          Effect.catchTag('SchemaError', error =>
            Effect.fail(new AgentLoopFailure({ message: `run ${runId} has an unreadable input: ${error.message}`, hint: 'Start a new turn with agent.run.' })),
          ),
          Effect.catchTag(['UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'], runsFailure),
        )

      const describeAgent = (agent: ResolvedAgent) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const tools = yield* Effect.forEach(yield* toolsFor(agent), operationId =>
            Effect.map(Effect.option(kernel.operation(operationId)), operation => ({
              operationId,
              toolName: toolNameOf(operationId),
              available: Option.isSome(operation) && isUnaryOperation(operation.value),
            })),
          )
          const info: AgentInfo = {
            id: agent.id,
            description: agent.description,
            model: agent.model ?? null,
            systemPrompt: agent.systemPrompt,
            tools,
            approvalMode: agent.approvalMode,
            maxSteps: agent.maxSteps,
            isDefault: agent.isDefault,
          }
          return info
        })

      const dependencyFailure = (what: string) => (error: { readonly _tag: string; readonly message: string }) =>
        new AgentLoopFailure({ message: `${what} failed: ${error._tag}: ${error.message}`, hint: `Check the plugin that provides ${what}, then retry.` })

      return [
        ...runKind({
          kind: turnRunKind,
          description: 'One native agent turn: model calls and tool calls on a thread until the model stops.',
          input: TurnInput,
          output: TurnOutput,
          run: body,
        }),
        contribute(agentRun).impl({ name: 'native', strength: 'default', run: startTurn }),
        contribute(agentSteer).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const { detail, turn } = yield* loadTurn(input.runId)
              const mode = input.mode ?? 'next-step'
              const message = yield* kernel.invoke(messagesSend, { thread: turn.threadId, parts: [{ _tag: 'Text', text: input.text }] })
              const sent = { messageSeq: message.seq, messageId: message.id, mode }
              // Queued before any turn can read it, so the turn that does always reports it delivered.
              yield* steering.queue({ runId: detail.runId, threadId: turn.threadId, messageId: message.id, seq: message.seq, mode })
              const state = (yield* kernel.invoke(runsGet, { runId: detail.runId })).state
              if (activeStates.some(candidate => candidate === state)) return { runId: detail.runId, ...sent, delivered: 'next-step' as const }
              const started = yield* kernel.invoke(agentRun, { threadId: turn.threadId, agent: turn.agent, model: turn.model })
              return {
                runId: started.runId,
                ...sent,
                delivered: started.runId === detail.runId ? ('next-step' as const) : ('new-run' as const),
              }
            }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
        }),
        contribute(agentInterrupt).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* loadTurn(input.runId)
              const cancelled = yield* kernel.invoke(
                runsCancel,
                input.reason === undefined ? { runId: input.runId } : { runId: input.runId, reason: input.reason },
              )
              const abort = aborts.get(input.runId)
              if (abort !== undefined) yield* Deferred.succeed(abort, undefined)
              return { runId: input.runId, state: cancelled.run.state }
            }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
        }),
        contribute(agentsList).impl({ name: 'configured', strength: 'default', run: () => Effect.forEach(settings.agents, describeAgent) }),
        contribute(agentsGet).impl({
          name: 'configured',
          strength: 'default',
          run: input => Effect.flatMap(settings.agent(input.id), describeAgent),
        }),
        contribute(agentContext).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const agent = yield* settings.agent(input.agent)
              const model = yield* settings.modelFor(agent, input.model)
              const thread = yield* kernel.invoke(threadsGet, { thread: input.threadId })
              const { prompt } = yield* assemblePrompt({
                threadId: input.threadId,
                agent,
                model,
                memory: settings.memory,
                project: thread.project ?? undefined,
              })
              const { history: _history, ...context } = prompt
              return context
            }).pipe(Effect.catchTag('InstructionsError', dependencyFailure('instructions.resolve'))),
        }),
        contribute(agentTools).impl({
          name: 'native',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const agent = yield* settings.agent(input.agent)
              const messages = input.threadId === undefined ? [] : yield* threadMessages(input.threadId)
              const resolved = yield* DeferredTools.resolve(agent, messages)
              const toolset: AgentToolset = {
                agent: agent.id,
                mode: resolved.mode,
                alwaysLoaded: DeferredTools.refsOf(resolved.alwaysLoaded),
                loaded: DeferredTools.refsOf(resolved.loaded),
                catalog: { size: resolved.catalogSize, estimatedTokens: resolved.catalogTokens },
                offered: { tools: resolved.toolset.specs.length, estimatedTokens: DeferredTools.estimateTokens(resolved.toolset.specs) },
              }
              return toolset
            }),
        }),
        contribute(contextCompact).impl({
          name: 'summarize',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const overrides = yield* ThreadSettings.overrides(input.threadId)
              const agent = yield* settings.agent(input.agent ?? Option.getOrUndefined(overrides.agent))
              const model = yield* settings.modelFor(agent, input.model ?? Option.getOrUndefined(overrides.model))
              return yield* compactThread({
                threadId: input.threadId,
                agent,
                model,
                settings: ThreadSettings.compactionFor(settings, overrides),
                memory: settings.memory,
                force: input.force ?? false,
                idempotencyKey: input.idempotencyKey,
              })
            }).pipe(Effect.catchTag(['InstructionsError', 'ModelError'], dependencyFailure('the compaction model call'))),
        }),
        contribute(agentEvents).impl({
          name: 'live',
          run: input =>
            Stream.unwrap(
              Effect.map(bus.subscribe(agentEventsTopic), deliveries =>
                deliveries.pipe(
                  Stream.filter(
                    delivery =>
                      delivery._tag === 'Lagged' ||
                      ((input.runId === undefined || delivery.value.runId === input.runId) &&
                        (input.threadId === undefined || delivery.value.threadId === input.threadId)),
                  ),
                  Stream.map(delivery => (delivery._tag === 'Lagged' ? delivery : delivery.value)),
                ),
              ),
            ),
        }),
        // An agent that may call runs.approve would approve its own tool calls; approvals come from people.
        contribute(runsApprove).admit({
          name: 'humans-approve',
          guard: () =>
            Effect.map(Effect.service(CurrentInvocation), invocation =>
              invocation.participant.kind === 'agent'
                ? Verdict.deny('agents cannot approve runs; ask the user to approve it with runs.approve')
                : Verdict.allow,
            ),
        }),
      ]
    }),
  })
