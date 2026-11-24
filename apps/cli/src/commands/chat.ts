import { agentEvents, agentRun, turnRunKind } from '@maocode/agent-loop'
import { type KernelShape } from '@maocode/kernel'
import { type RunSummary, runsApprove, runsGet, runsReject, runsWatch } from '@maocode/runs'
import { messagesSend, threadsCreate, threadsGet } from '@maocode/threads/contracts'
import { workspacesGet } from '@maocode/workspace-jj/contracts'
import { Prompt } from 'effect/cli'
import { Deferred, Effect, Fiber, Stdio, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

export interface ChatOptions {
  /** A thread id, or `new` to create one titled from the message. */
  readonly thread: string
  readonly message: string
  readonly agent: string | undefined
  readonly model: string | undefined
  /** Approve every parked tool call without asking (`--yes`). */
  readonly yes: boolean
  /** `--workspace`: create the thread's JJ workspace when the thread is created. */
  readonly workspace: boolean
}

const titleOf = (message: string) => (message.length <= 60 ? message : `${message.slice(0, 57)}...`)

/** `y/n` on a terminal; a non-interactive stdin gets a recovery hint instead of a hang. */
const askApproval = (reason: string) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const terminal = yield* stdio.stdinIsTerminal
    if (!terminal)
      return yield* cliErrors.failure(
        'the run needs approval for a tool call, but stdin is not a terminal',
        'Re-run with --yes to approve tool calls automatically, or approve it in another shell with `mao runs approve <runId>`.',
      )
    const out = yield* Output
    yield* out.status(`approval needed: ${reason}`)
    return yield* Prompt.run(Prompt.Confirm({ message: 'Approve this call?', initial: false })).pipe(Effect.catchTag('QuitError', () => Effect.succeed(false)))
  })

/** Prints live turn progress: text deltas verbatim, tool calls and approvals as bracketed lines. */
const printAgentEvents = (kernel: KernelShape, threadId: string, subscribed: Deferred.Deferred<void>, finished: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const out = yield* Output
    // Text arrives as deltas across steps; one newline per step that wrote text keeps stdout readable.
    let wrote = false
    yield* kernel.stream(agentEvents, { threadId }).pipe(
      Stream.onStart(Deferred.succeed(subscribed, undefined)),
      Stream.runForEach(event => {
        switch (event._tag) {
          case 'TextDelta':
            wrote = true
            return out.write(event.delta)
          case 'ToolCalled': {
            // Close the model's text line before the diagnostic, so stdout-shaped text stays readable.
            const separator = wrote ? out.line('') : Effect.void
            wrote = false
            return Effect.andThen(separator, out.status(`[tool ${event.operationId}]`))
          }
          case 'ToolFinished':
            return event.isError ? out.status('[failed]') : Effect.void
          case 'ApprovalNeeded':
            return out.status(`[approval needed: ${event.reason}]`)
          case 'TurnFinished':
            return Effect.andThen(wrote ? out.line('') : Effect.void, Deferred.succeed(finished, undefined))
          case 'StepFinished':
            return wrote
              ? Effect.andThen(
                  out.line(''),
                  Effect.sync(() => {
                    wrote = false
                  }),
                )
              : Effect.void
          case 'StepStarted':
          case 'ReasoningDelta':
          case 'Compacted':
            return Effect.void
        }
      }),
      Effect.catchCause(() => Effect.void),
    )
  })

/** Lifecycle lines from the run journal (replayed from `started`), so a parked or resumed run is visible. */
const followRun = (kernel: KernelShape, runId: string) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* kernel.stream(runsWatch, { runId }).pipe(
      Stream.runForEach(entry =>
        entry.event._tag === 'Lifecycle'
          ? out.status(`[run ${entry.event.state}${entry.event.reason === null ? '' : `: ${entry.event.reason}`}]`)
          : out.status(`[run activity ${entry.event.name} ${entry.event.status}]`),
      ),
      Effect.catchCause(() => Effect.void),
    )
  })

/** Answers every parked approval (unless `--yes`), then reports the settled run. */
const driveTurn = (kernel: KernelShape, options: { readonly runId: string; readonly yes: boolean }) =>
  Effect.gen(function* () {
    const out = yield* Output
    let run: RunSummary = yield* kernel.invoke(runsGet, { runId: options.runId }).pipe(Effect.mapError(cliErrors.renderError))
    while (run.state === 'waitingApproval' && run.pendingApproval !== null) {
      const pending = run.pendingApproval
      const approved = options.yes || (yield* askApproval(pending.reason))
      const answer = approved
        ? yield* kernel.invoke(runsApprove, { runId: run.runId, approval: pending.key }).pipe(Effect.mapError(cliErrors.renderError))
        : yield* kernel
            .invoke(runsReject, { runId: run.runId, approval: pending.key, reason: 'rejected by the operator from the CLI' })
            .pipe(Effect.mapError(cliErrors.renderError))
      run = answer.run
    }
    yield* out.status(`run ${run.runId}: ${run.state}${run.reason === null ? '' : ` — ${run.reason}`}`)
    if (run.state === 'failed')
      return yield* cliErrors.failure(
        `the turn failed: ${run.reason ?? 'no reason recorded'}`,
        `Inspect it with \`mao runs show ${run.runId}\`. A retry asks for approval again; a new message starts a new turn.`,
      )
    return run
  })

export const runChat = (options: ChatOptions) => {
  if (options.workspace && options.thread !== 'new')
    return Effect.fail(
      cliErrors.failure(
        '--workspace creates a workspace together with a new thread',
        'Run `mao chat new "<text>" --workspace`, or create the workspace explicitly with `mao workspaces create` from another shell.',
      ),
    )
  return withCliRuntime(
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const threadId =
          options.thread === 'new'
            ? (yield* kernel.invoke(threadsCreate, { title: titleOf(options.message), project }).pipe(Effect.mapError(cliErrors.renderError))).id
            : (yield* kernel.invoke(threadsGet, { thread: options.thread }).pipe(Effect.mapError(cliErrors.renderError))).id

        if (options.workspace) {
          const workspace = yield* kernel
            .invoke(workspacesGet, { thread: threadId })
            .pipe(
              Effect.catch(error =>
                cliErrors.failure(
                  `thread ${threadId} was created without a JJ workspace (${error._tag})`,
                  'Enable the workspace built-in (plugins.builtin.workspace) or create one with `mao workspaces create`. The thread itself exists and is usable.',
                ),
              ),
            )
          yield* out.status(`workspace ${workspace.path}`)
        }

        // Subscribe before the turn starts, so the first deltas are not lost.
        const subscribed = yield* Deferred.make<void>()
        const finished = yield* Deferred.make<void>()
        const events = yield* Effect.forkChild(printAgentEvents(kernel, threadId, subscribed, finished), { startImmediately: true })
        yield* Deferred.await(subscribed)

        yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: options.message }] }).pipe(Effect.mapError(cliErrors.renderError))

        const started = yield* kernel
          .invoke(agentRun, {
            threadId,
            wait: true,
            ...(options.agent === undefined ? {} : { agent: options.agent }),
            ...(options.model === undefined ? {} : { model: options.model }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))

        const following = yield* Effect.forkChild(followRun(kernel, started.runId), { startImmediately: true })
        const settled = yield* driveTurn(kernel, { runId: started.runId, yes: options.yes })
        // Only the native loop publishes agent.events; its completed turn published TurnFinished before the run settled,
        // so waiting for it flushes the queued text deltas. An external runtime (`agent.external.<id>`) publishes none:
        // its run's terminal state is the turn's completion signal, and waiting on the event stream would stall the CLI.
        // The timeout is a safety net only: a native turn that published nothing must not hang the CLI.
        if (settled.state === 'completed' && settled.kind === turnRunKind) yield* Deferred.await(finished).pipe(Effect.timeoutOption('5 seconds'))
        yield* Fiber.interrupt(following)
        yield* Fiber.interrupt(events)
      }),
    {
      capabilities: ['models', 'tools', 'instructions', 'memory', 'workspace', 'agent-loop'],
      autoWorkspace: options.workspace,
    },
  )
}
