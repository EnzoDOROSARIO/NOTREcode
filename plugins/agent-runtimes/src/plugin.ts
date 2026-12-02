import {
  agentEventsTopic,
  type AgentInfo,
  AgentLoopFailure,
  AgentNotFound,
  agentInterrupt,
  agentRun,
  agentsGet,
  agentSteer,
  agentsList,
  NothingToRun,
  SteerUnsupported,
} from '@maocode/agent-loop'
import { EventBuses } from '@maocode/events-bus'
import { contribute, CurrentInvocation, definePlugin, Kernel, whenLoaded } from '@maocode/kernel'
import { runKind, runsCancel, runsGet, runsList, runsStart, type RunSummary, runsWatch } from '@maocode/runs'
import { messagesSend, ThreadArchived, threadsGet } from '@maocode/threads/contracts'
import { ChildProcessSpawner } from 'effect/process'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { resolveSetting } from '@maocode/runtime-contracts/config-resolve'
import { Config, Effect, FileSystem, Option, Path, Schema, Semaphore, Stream } from 'effect'
import {
  type ExternalAgentDefinition,
  ExternalAgentDefinition as ExternalAgentDefinitionSchema,
  type ExternalProtocol,
  agentExternalModels,
  externalTurnKindOf,
  type ExternalModelCatalog,
  ExternalTurnInput,
  ExternalTurnOutput,
  harnessVersionTargets,
  protocolRegistry,
  UnknownProtocol,
  vibeProtocolId,
} from '@maocode/agent-runtime-contracts'
import { ExternalThreadHistory } from './history.ts'
import { cliModel, Protocols } from './protocols.ts'
import { externalTurnBody } from './turn.ts'

const activeStates = ['queued', 'running', 'waitingApproval', 'paused'] as const
const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

const runsFailure = (error: { readonly _tag: string }) =>
  new AgentLoopFailure({ message: `runs failed: ${error._tag}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })

const decodeTurnInput = Schema.decodeUnknownOption(ExternalTurnInput)

/**
 * The installation's strict quota mode: a turn checks an account's own reading before it starts a CLI, waits on disk for
 * the reset a spent plan names, and never runs the CLI's ambient login. Read once per claim, then carried by the turn.
 */
const externalQuotaHolds = 'MAOCODE_EXTERNAL_QUOTA_HOLDS'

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
  // A native model id cannot run here: the CLI takes only its own provider's ids, and its ids run nowhere else.
  external: true,
})

/**
 * The model choice a journaled turn carries: an absent `model`/`selectedModel` is a turn that selected none, which is not
 * the same as one that selected a value, so each is left out rather than written as undefined.
 */
const choiceOf = (model: string | undefined, selectedModel: string | undefined): Pick<typeof ExternalTurnInput.Type, 'model' | 'selectedModel'> => {
  if (model !== undefined && selectedModel !== undefined) return { model, selectedModel }
  if (model !== undefined) return { model }
  if (selectedModel !== undefined) return { selectedModel }
  return {}
}

/** What `config.get` answers for the selected default agent: the first setting's value, by scope precedence. */
const DefaultAgentView = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Unknown })) })

/**
 * The agent an unnamed turn runs (`agent-loop.defaultAgent`); `default` when the config plugin is not loaded. The native
 * loop keeps its own id and hands the turn over, so the runtime marks itself default from this one setting.
 */
const selectedDefaultAgent = Effect.gen(function* () {
  const kernel = yield* Kernel
  const read = yield* Effect.option(kernel.invokeEncoded('config.get', { key: 'agent-loop.defaultAgent' }))
  const value = Option.flatMap(read, Schema.decodeUnknownOption(DefaultAgentView)).pipe(
    Option.flatMap(decoded => Option.fromNullishOr(decoded.settings[0]?.value)),
  )
  return Option.isSome(value) && typeof value.value === 'string' ? value.value : 'default'
})

/**
 * The generic external-agent runtime: one `agent.run` impl for `definition.id`, its own `agent.external.<id>` run kind, an
 * `agents.list`/`agents.get` entry, and an `agent.interrupt` that kills the CLI's process group. The two built-ins
 * (`claudeCodeRuntime`, `codexRuntime`) only choose the protocol, id and defaults. The protocols it may name come from
 * the `Protocols` layer; `extra.protocols` adds to them for this one runtime, for a test or a one-off adapter.
 */
export const externalAgentPlugin = (options: ExternalAgentDefinition, extra?: { readonly protocols?: ReadonlyArray<ExternalProtocol> }) =>
  definePlugin({
    id: `agent-runtimes-${options.id}`,
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const definition = yield* Schema.decodeUnknownEffect(ExternalAgentDefinitionSchema)(options)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const bus = yield* EventBuses.resolve()
      // A CLI whose stream cannot name its session or its usage writes a report file instead: its directory and its
      // contents are the caller's filesystem, once per attempt.
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const forkScope = yield* Effect.scope
      // The protocols this boot resolves, from the layer (`Protocols` defaults to the five adapters), plus any a caller
      // hands this one runtime: a provider adds itself instead of editing the built-ins.
      const registry = protocolRegistry([...(yield* Protocols), ...(extra?.protocols ?? [])])
      const resolved = registry.of(definition.protocol)
      if (Option.isNone(resolved))
        return yield* new UnknownProtocol({
          protocol: definition.protocol,
          known: registry.known(),
          hint: `Set this runtime's protocol to one of the loaded ids (${registry.known().join(', ')}), or pass the protocol that speaks this CLI.`,
        })
      const protocol = resolved.value
      const binary = definition.binary ?? protocol.binary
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
        auth: definition.auth ?? 'cli',
        // Only a remote turn runs it: a local CLI starts in the workspace it already installed its dependencies in.
        remoteSetup: definition.remoteSetup,
        /** Four hours: a worker turn survives a long build, and a lost worker still leaves a limit that ends it. */
        remoteTurnTimeoutMs: definition.remoteTurnTimeoutMs ?? 14_400_000,
        publish: event => bus.publish(agentEventsTopic, event),
        spawner,
        fileSystem,
        path,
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
              // The thread's own `agent-loop.defaultModel` selects the model when the caller names none, read here at the
              // turn's boundary: this turn runs what the thread asked for, not what the next one sets.
              const selected = yield* resolveSetting({ key: 'agent-loop.defaultModel', threadId: thread.id, schema: Schema.String, threadOnly: true })
              const selectedModel = Option.getOrUndefined(selected)
              const stored = definition.resume === false || input.freshSession === true ? null : ExternalThreadHistory.session(messages, definition.id)
              // A CLI that takes a model only when it opens a session (Vibe) keeps running the one that session started
              // with: a different requested model starts a fresh session instead of running the previous model unasked.
              const asked = input.model ?? selectedModel
              const requested = asked === undefined ? undefined : Option.getOrUndefined(cliModel(definition.id, asked))
              const session = stored !== null && definition.protocol === vibeProtocolId && requested !== undefined && stored.model !== requested ? null : stored
              return {
                _tag: 'Claimed' as const,
                runId: input.runId ?? crypto.randomUUID(),
                after,
                through,
                session,
                selectedModel,
              }
            }),
          )
          if (claimed._tag === 'Joined') return { runId: claimed.run.runId, started: false, state: claimed.run.state }
          /** The model choice the turn froze: it rides along only when one was made, so an unselected model stays unset. */
          const choice = choiceOf(input.model, claimed.selectedModel)
          const unbound: typeof ExternalTurnInput.Type = {
            threadId: thread.id,
            agent: definition.id,
            user: caller.participant,
            after: claimed.after,
            through: claimed.through,
            sessionId: claimed.session?.sessionId ?? null,
            sessionAccount: claimed.session?.account ?? null,
          }
          // The account and worker this turn must run as, journaled with the turn so a replay reads the same binding.
          const opened: typeof ExternalTurnInput.Type = input.execution === undefined ? unbound : { ...unbound, execution: input.execution }
          // A CLI that refuses `--model` on a resume keeps running the alias the session was opened with: the turn
          // carries it, so its messages, its usage and the next marker name that alias and not the runtime's default.
          const session = claimed.session?.model
          const based = session === null || session === undefined ? opened : { ...opened, sessionModel: session }
          const plainTurn: typeof ExternalTurnInput.Type = { ...based, ...choice }
          // Strict quota is an installation's choice and is frozen here, on the turn it was claimed for: a replay after a
          // restart keeps the mode the turn was claimed in, whatever the environment says by then.
          const strictQuota = yield* Config.Boolean(externalQuotaHolds).pipe(
            Config.withDefault(false),
            Effect.orElseSucceed(() => false),
          )
          // The thread's project rides along so the usage it records is grouped under it.
          const basedTurn: typeof ExternalTurnInput.Type = thread.project === null ? plainTurn : { ...plainTurn, project: thread.project }
          const turn: typeof ExternalTurnInput.Type = strictQuota ? { ...basedTurn, strictQuota: true } : basedTurn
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
        whenLoaded(
          contribute(harnessVersionTargets).finalize({
            name: definition.id,
            map: targets => Effect.succeed([...targets, { agent: definition.id, protocol: definition.protocol, binary, args }]),
          }),
        ),
        ...runKind({
          kind,
          description: 'One external agent CLI turn on a thread: spawn the CLI in the workspace, post its output, record its usage.',
          input: ExternalTurnInput,
          output: ExternalTurnOutput,
          startOperation: agentRun.id,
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
          map: agents =>
            // `agent-loop.defaultAgent` selects this runtime's agent by id: add its entry and mark it the default where
            // the caller reads it, leaving every other entry as its own plugin described it.
            Effect.map(selectedDefaultAgent, selected => {
              const listed = agents.some(agent => agent.id === definition.id) ? agents : [...agents, { ...info, isDefault: selected === definition.id }]
              if (selected !== definition.id) return listed
              return listed.map(agent => (agent.isDefault === (agent.id === definition.id) ? agent : { ...agent, isDefault: agent.id === definition.id }))
            }),
        }),
        /**
         * `agents.list { includeModels: true }` also answers this CLI's own model ids, read through the account plugin's
         * seam: a picker then offers a (agent, model) pair the CLI can run, instead of a name it may refuse. A plain list
         * starts nothing, and an installation without an account plugin answers its rows unchanged.
         */
        contribute(agentsList).around({
          name: `${definition.id}-models`,
          band: 'policy',
          wrap: next => input =>
            Effect.gen(function* () {
              const rows = yield* next(input)
              if (input.includeModels !== true) return rows
              const kernel = yield* Kernel
              const knows = Option.isSome(yield* Effect.option(kernel.operation(agentExternalModels.id)))
              if (!knows) return rows
              const catalog = yield* kernel
                .invoke(agentExternalModels, { agent: definition.id })
                .pipe(Effect.orElseSucceed((): ExternalModelCatalog => ({ choices: [], state: 'unavailable', detail: 'the catalog read failed' })))
              return rows.map(row =>
                row.id === definition.id ? { ...row, modelChoices: catalog.choices, modelCatalog: { state: catalog.state, detail: catalog.detail } } : row,
              )
            }),
        }),
        contribute(agentsGet).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            input.id === definition.id ? Effect.map(selectedDefaultAgent, selected => ({ ...info, isDefault: selected === definition.id })) : next(input),
        }),
        /**
         * A CLI turn reads its prompt once, at spawn (stdin is closed after it), so its next safe point is the end of the
         * turn: the message is posted now and a follow-up turn, resuming the same CLI session, starts once this one
         * settles. `now` would need the CLI to accept input mid-turn, which `claude -p` and `codex exec` do not.
         */
        contribute(agentSteer).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const detail = yield* kernel
                .invoke(runsGet, { runId: input.runId })
                .pipe(Effect.catchTag(runErrorTags, error => (error._tag === 'RunNotFound' ? Effect.succeed(null) : Effect.fail(runsFailure(error)))))
              if (detail === null || detail.kind !== kind) return yield* next(input)
              const mode = input.mode ?? 'next-step'
              if (mode === 'now')
                return yield* new SteerUnsupported({
                  runId: input.runId,
                  mode,
                  hint: `${definition.id} reads its prompt only when it starts; steer with mode "next-step" (the message starts the next turn), or agent.interrupt the run and send it.`,
                })
              const turn = decodeTurnInput(detail.input)
              if (turn._tag === 'None') return yield* next(input)
              const threadId = turn.value.threadId
              /** The turn that answers the steering message: it keeps the explicit model the journaled turn was asked for. */
              const nextTurn = (thread: string, model: string | undefined): typeof agentRun.input.Type =>
                model === undefined ? { threadId: thread, agent: definition.id } : { threadId: thread, agent: definition.id, model }
              const message = yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: input.text }] })
              const sent = { messageSeq: message.seq, messageId: message.id, mode }
              if (activeStates.some(state => state === detail.state)) {
                const followUp = kernel.stream(runsWatch, { runId: input.runId }).pipe(
                  Stream.filter(entry => entry.event._tag === 'Lifecycle' && ['completed', 'failed', 'cancelled'].includes(entry.event.state)),
                  Stream.runHead,
                  // The follow-up answers the same request: an explicit model is kept for it, and a thread with none
                  // resolves the setting it has by then.
                  Effect.andThen(start(nextTurn(threadId, turn.value.model))),
                  Effect.catchCause(cause => Effect.logWarning('the follow-up turn for a steering message did not start; call agent.run', { cause })),
                )
                yield* Effect.forkIn(followUp, forkScope)
                return { runId: input.runId, ...sent, delivered: 'next-step' as const }
              }
              const started = yield* start(nextTurn(threadId, turn.value.model))
              return { runId: started.runId, ...sent, delivered: 'new-run' as const }
            }),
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
