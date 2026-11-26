import { type Invocation, Kernel, withInvocation } from '@maocode/kernel'
import { notificationsTerminal } from '@maocode/inbox/contracts'
import type { TerminalNotification } from '@maocode/inbox/osc'
import { usageRecord } from '@maocode/observability'
import { reportHealth } from '@maocode/observability/health'
import { activity, RunScope } from '@maocode/runs'
import { type MessagePart, messagesSend } from '@maocode/threads/contracts'
import { approvalsGetMode, isFullAccess, workspaceRoot } from '@maocode/tools-core/contracts'
import type { ChildProcessSpawner } from 'effect/process'
import { Effect, Option, Ref, Schema } from 'effect'
import {
  agentExternalAccount,
  agentExternalAccountFailed,
  agentExternalRateLimits,
  type ExternalAccountLease,
  ExternalAgentFailure,
  type ExternalEvent,
  ExternalProcessResult,
  type ExternalProtocol,
  type ExternalTurnInput,
  sessionMarkerKind,
} from './contracts.ts'
import { ExternalThreadHistory } from './history.ts'
import { runExternalProcess } from './process.ts'
import { runRemoteExternalProcess } from './remote-process.ts'

const participantIdOf = (agent: string) => `agent:${agent}`

const partOf = (event: ExternalEvent): MessagePart | undefined => {
  switch (event._tag) {
    case 'Text':
      return event.text.trim() === '' ? undefined : { _tag: 'Text', text: event.text }
    case 'Reasoning':
      return { _tag: 'Extension', kind: 'agent.reasoning', data: { text: event.text } }
    case 'ToolCall':
      return { _tag: 'ToolCall', callId: event.callId, tool: event.tool, input: event.input }
    case 'ToolResult':
      return { _tag: 'ToolResult', callId: event.callId, output: event.output, isError: event.isError }
    default:
      return undefined
  }
}

const failureHint = (binary: string, fullAccess: boolean) =>
  `Check that ${binary} is authenticated and can run in the workspace, read its stderr in the run reason, then call agent.run again. To start a fresh CLI session, load the runtime with { resume: false }.${fullAccess ? '' : ' This thread is not in full-access mode, so the CLI refuses any tool it would have to ask about: switch it with approvals.setMode (or `mao config set approvals.mode full-access --thread <id>`), then retry agent.run.'}`

/** Quota first: a provider's rate-limit text often also says "sign in to upgrade". */
const refusalOf = (text: string): 'quota' | 'auth' | null => {
  if (/usage limit|rate[ _-]?limit|limit reached|hit your limit|quota|out of credits|insufficient_quota|\b429\b/i.test(text)) return 'quota'
  if (/not logged in|please run \/login|unauthori[sz]ed|authenticat|\b401\b|invalid api key|login required|not signed in/i.test(text)) return 'auth'
  return null
}

const noAccount: ExternalAccountLease = { account: null, environment: {} }

export interface TurnDeps {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly protocol: ExternalProtocol
  readonly model: string | undefined
  /** Accounts tried per turn when the account plugin reports a refused one (quota, sign-in). */
  readonly accountAttempts: number
  readonly register: (runId: string, kill: Effect.Effect<void>) => void
  readonly unregister: (runId: string) => void
}

/**
 * One `agent.external` run: spawn the CLI in the thread's workspace on the pending messages, journal the turn as one
 * activity, post its text/tool messages as the external agent, record reported usage, and store its session id.
 */
export const externalTurnBody = (deps: TurnDeps) => (input: ExternalTurnInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runId = (yield* RunScope).runId
    const as: Invocation = {
      participant: { id: participantIdOf(input.agent), kind: 'agent', onBehalfOf: input.user },
      scope: { thread: input.threadId },
      correlationId: runId,
    }
    const prompt = yield* ExternalThreadHistory.prompt({ threadId: input.threadId, after: input.after, through: input.through, agent: input.agent })
    if (prompt.trim() === '')
      return yield* new ExternalAgentFailure({
        message: `no pending messages for ${input.agent} on thread ${input.threadId}`,
        hint: 'Post a message with messages.send, then call agent.run.',
      })
    // As the agent, in the thread: a per-thread workspace plugin resolves this thread's directory, not the project's.
    const root = yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation(as))
    // Only a full-access thread lets the CLI pass its own auto-approve flag. Without the approvals plugin nothing is
    // approved, so a turn that needs a tool is refused instead of running unasked.
    const approvalsLoaded = Option.isSome(yield* Effect.option(kernel.operation(approvalsGetMode.id)))
    const fullAccess = approvalsLoaded
      ? isFullAccess((yield* kernel.invoke(approvalsGetMode, { thread: input.threadId }).pipe(withInvocation(as))).mode)
      : false
    const sessionId = yield* Ref.make<string | null>(input.sessionId)
    const model = yield* Ref.make<string | null>(null)
    const failure = yield* Ref.make<string | null>(null)
    const toolCalls = yield* Ref.make(0)
    /** Content messages posted (not session markers): a refused account is retried only before any. */
    const produced = yield* Ref.make(0)
    const currentAccount = yield* Ref.make<string | null>(null)
    const accountsLoaded = Option.isSome(yield* Effect.option(kernel.operation(agentExternalAccount.id)))
    const rateLimitsLoaded = Option.isSome(yield* Effect.option(kernel.operation(agentExternalRateLimits.id)))
    const lease = (exclude: ReadonlyArray<string>) =>
      accountsLoaded
        ? kernel.invoke(agentExternalAccount, { agent: input.agent, threadId: input.threadId, exclude: [...exclude] }).pipe(
            withInvocation(as),
            // The run reason carries only the message, so the way out goes in it too.
            Effect.catchTag('ExternalAccountUnavailable', error =>
              Effect.fail(new ExternalAgentFailure({ message: `${error.message}. ${error.hint}`, hint: error.hint })),
            ),
          )
        : Effect.succeed(noAccount)

    const post = (parts: ReadonlyArray<MessagePart>) => {
      const [first, ...rest] = parts
      if (first === undefined) return Effect.void
      const nonEmpty: [MessagePart, ...Array<MessagePart>] = [first, ...rest]
      return Effect.asVoid(kernel.invoke(messagesSend, { thread: input.threadId, parts: nonEmpty }).pipe(withInvocation(as)))
    }

    const onEvents = (events: ReadonlyArray<ExternalEvent>) =>
      Effect.gen(function* () {
        const parts: Array<MessagePart> = []
        // Events are applied in stream order: a session marker or usage line must land before the parts on the same line.
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
        for (const event of events) {
          if (event._tag === 'Session') {
            // A protocol may name its session on every line (opencode does): the marker records a change, not a line.
            const previous = yield* Ref.get(sessionId)
            yield* Ref.set(sessionId, event.sessionId)
            if (event.sessionId !== previous)
              yield* post([
                {
                  _tag: 'Extension',
                  kind: sessionMarkerKind,
                  data: { agent: input.agent, sessionId: event.sessionId, account: yield* Ref.get(currentAccount) },
                },
              ])
            continue
          }
          if (event._tag === 'Model') {
            yield* Ref.set(model, event.model)
            continue
          }
          if (event._tag === 'Failure') {
            yield* Ref.set(failure, event.message)
            continue
          }
          if (event._tag === 'RateLimits') {
            const account = yield* Ref.get(currentAccount)
            if (account === null || !rateLimitsLoaded) continue
            yield* kernel.invoke(agentExternalRateLimits, { agent: input.agent, threadId: input.threadId, account, windows: event.windows }).pipe(
              withInvocation(as),
              // A quota reading is a routing hint: losing one must not fail the turn.
              Effect.catch(error => Effect.logDebug('agent.external.rateLimits was not recorded', { agent: input.agent, account, error: String(error) })),
            )
            continue
          }
          if (event._tag === 'Usage') {
            if (event.inputTokens === 0 && event.outputTokens === 0) continue
            yield* kernel
              .invoke(usageRecord, {
                provider: event.provider,
                model: event.model ?? (yield* Ref.get(model)) ?? deps.model ?? deps.protocol.defaultModel,
                thread: input.threadId,
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                cachedTokens: event.cachedTokens,
                costMicros: event.costMicros,
                measured: true,
              })
              .pipe(
                withInvocation(as),
                // The tokens are spent either way; a broken meter must not lose the answer.
                Effect.catch(error =>
                  Effect.andThen(
                    Effect.logWarning('usage.record failed; this external turn is not counted against budgets', { agent: input.agent, error: String(error) }),
                    reportHealth({
                      source: 'usage.record',
                      problem: 'an external agent turn was not recorded, so usage reports and budgets miss it',
                      hint: 'Check that the SQLite database under MAOCODE_HOME is writable (usage.report shows what was recorded), then retry.',
                      error,
                    }),
                  ),
                ),
              )
            continue
          }
          const part = partOf(event)
          if (part !== undefined) parts.push(part)
          if (event._tag === 'ToolCall') yield* Ref.update(toolCalls, count => count + 1)
        }
        if (parts.length > 0) yield* Ref.update(produced, count => count + 1)
        yield* post(parts)
      })

    const notificationsLoaded = Option.isSome(yield* Effect.option(kernel.operation(notificationsTerminal.id)))
    /** The CLI asked for attention with a terminal escape: an inbox row for the user, sourced to this agent and thread. */
    const onNotifications = (found: ReadonlyArray<TerminalNotification>) => {
      const [first, ...rest] = found.map(notification => ({ title: notification.title, body: notification.body }))
      if (!notificationsLoaded || first === undefined) return Effect.void
      return kernel.invoke(notificationsTerminal, { source: { kind: 'agent', id: input.agent }, thread: input.threadId, notifications: [first, ...rest] }).pipe(
        withInvocation(as),
        Effect.asVoid,
        Effect.catch(error =>
          Effect.logWarning('a terminal notification from the external agent was not recorded', { agent: input.agent, error: String(error) }),
        ),
      )
    }

    /** One CLI process per account, until one is not refused or the attempts run out. */
    const attempts = Effect.gen(function* () {
      const failed: Array<string> = []
      while (true) {
        const leased = yield* lease(failed)
        // A CLI session lives in the profile that created it: another account starts fresh.
        const resumable = leased.account === (input.sessionAccount ?? null) ? input.sessionId : null
        yield* Ref.set(currentAccount, leased.account)
        yield* Ref.set(sessionId, resumable)
        yield* Ref.set(failure, null)
        const producedBefore = yield* Ref.get(produced)
        const request = {
          binary: deps.binary,
          extraArgs: deps.args,
          cwd: root.root,
          environment: leased.environment,
          protocol: deps.protocol,
          prompt,
          sessionId: resumable,
          fullAccess,
          register: (kill: Effect.Effect<void>) => deps.register(runId, kill),
          unregister: () => deps.unregister(runId),
          onEvents,
          onNotifications,
        }
        // A lease naming a worker means the profile (and its quota) lives there: the CLI runs in that worker's snapshot.
        const host = leased.host
        const result = yield* host === undefined || host === 'local'
          ? Effect.map(runExternalProcess(deps.spawner, request), outcome => ({ ...outcome, ranOn: 'local' }))
          : runRemoteExternalProcess({ ...request, workerId: host, workspace: root.root })
        const reported = yield* Ref.get(failure)
        const silent = (yield* Ref.get(produced)) === producedBefore
        const refusal =
          (reported !== null || result.exitCode !== 0) && silent && result.signal === null ? refusalOf(`${reported ?? ''}\n${result.stderr}`) : null
        if (leased.account === null || refusal === null) return { ...result, account: leased.account, failedAccounts: failed }
        const answer = yield* kernel
          .invoke(agentExternalAccountFailed, {
            agent: input.agent,
            threadId: input.threadId,
            account: leased.account,
            reason: refusal,
            message: (reported ?? result.stderr).slice(0, 500),
          })
          .pipe(withInvocation(as))
        if (!answer.retry || failed.length + 1 >= deps.accountAttempts)
          return { ...result, account: leased.account, failedAccounts: [...failed, leased.account] }
        failed.push(leased.account)
        yield* Effect.annotateCurrentSpan({ 'account.fallback.from': leased.account, 'account.fallback.reason': refusal })
      }
    })

    const outcome: ExternalProcessResult = yield* activity('external', () => attempts, { output: ExternalProcessResult })
    // A cancel that arrived while the CLI ran applies here, before its outcome is interpreted.
    yield* activity('settle', () => Effect.succeed({}), { output: Schema.Struct({}) })
    const storedSession = yield* Ref.get(sessionId)
    const reportedFailure = yield* Ref.get(failure)
    if (reportedFailure !== null)
      return yield* new ExternalAgentFailure({
        message: `the external agent reported a failure: ${reportedFailure}${outcome.stderr === '' ? '' : ` (stderr: ${outcome.stderr})`}`,
        hint: failureHint(deps.binary, fullAccess),
      })
    if (outcome.exitCode !== 0)
      return yield* new ExternalAgentFailure({
        message: `the external agent exited with ${outcome.exitCode === null ? 'a signal' : `code ${outcome.exitCode}`}${outcome.signal === null ? '' : ` (${outcome.signal})`}${outcome.stderr === '' ? '' : ` (stderr: ${outcome.stderr})`}`,
        hint: failureHint(deps.binary, fullAccess),
      })
    return {
      sessionId: storedSession,
      exitCode: outcome.exitCode,
      toolCalls: yield* Ref.get(toolCalls),
      account: outcome.account ?? null,
      ranOn: outcome.ranOn ?? 'local',
    }
  })
