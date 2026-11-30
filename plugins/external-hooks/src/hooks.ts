import {
  type AnyOperation,
  type Contribution,
  contributeEach,
  CurrentInvocation,
  type EachContribution,
  type Invocation,
  OperationDenied,
  Verdict,
} from '@maocode/kernel'
import { agentStopCheck, ToolFeedback } from '@maocode/agent-loop/seams'
import { Clock, Effect, Option, Schema } from 'effect'
import { ClaudeHooks, type HookEvent } from './format.ts'
import type { HookRun } from './runner.ts'

/** One handler that runs: from a file or a composition block, with its approval already checked. */
export interface ActiveHook {
  readonly id: string
  readonly event: HookEvent
  readonly matcher: string
  readonly command: string
  readonly timeoutMs: number
  /** `PostToolUse` only: observe (fire and forget) instead of finalize. */
  readonly async: boolean
  readonly source: string
}

export interface HistoryEntry {
  readonly at: number
  readonly hook: string
  readonly event: HookEvent
  readonly operation: string
  readonly exitCode: number | null
  readonly outcome: 'allow' | 'deny' | 'ask' | 'rewrite' | 'ran' | 'error'
  readonly reason?: string
  readonly correlationId: string
}

/** What the contributions need from the plugin: the runner, the project directory, the history and the rewrite cache. */
export interface HookRuntime {
  readonly run: (hook: ActiveHook, payload: Schema.Json) => Effect.Effect<HookRun>
  readonly cwd: string
  readonly participants: 'agents' | 'all'
  readonly record: (entry: HistoryEntry) => Effect.Effect<void>
  readonly rewrites: RewriteCache
}

/** Bounded map from `(hook, call, input)` to a `PreToolUse` hook's `updatedInput`, so admit runs the hook once and prepare applies it. */
interface RewriteCache {
  readonly get: (key: string) => Rewrite | undefined
  readonly set: (key: string, value: Rewrite) => void
}

type Rewrite = { readonly _tag: 'Rewrite'; readonly input: Readonly<Record<string, Schema.Json>> } | { readonly _tag: 'Admitted' }

const makeRewriteCache = (capacity = 256): RewriteCache => {
  const entries = new Map<string, Rewrite>()
  return {
    get: key => entries.get(key),
    set: (key, value) => {
      entries.delete(key)
      entries.set(key, value)
      const oldest = entries.keys().next()
      if (entries.size > capacity && oldest.done !== true) entries.delete(oldest.value)
    },
  }
}

const toJson = Schema.decodeUnknownOption(Schema.Json)

/** An operation's value in its JSON form (dates as ISO strings…), as a hook reading stdin expects. */
const encodedOf = <Value>(schema: Schema.Codec<Value, unknown>, value: Value): Effect.Effect<Schema.Json> =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(value).pipe(
    Effect.map(encoded => Option.getOrElse(toJson(encoded), (): Schema.Json => null)),
    Effect.orElseSucceed((): Schema.Json => null),
  )

const basePayload = (invocation: Invocation, cwd: string, event: HookEvent) => ({
  session_id: invocation.scope['thread'] ?? invocation.correlationId,
  transcript_path: '',
  cwd,
  hook_event_name: event,
  permission_mode: 'default',
  ...(invocation.participant.kind === 'agent' ? { agent_type: invocation.participant.id } : {}),
})

const reasonOf = (run: HookRun, fallback: string) => run.stderr.trim().slice(0, 2_000) || fallback

/** What a `PreToolUse` hook decided, the history outcome it records, and why. */
interface PreToolUseVerdict {
  readonly verdict: Verdict
  readonly outcome: HistoryEntry['outcome']
  readonly reason?: string
}

/** Claude Code's `PreToolUse` contract → a verdict, and the rewritten input when the hook returns `updatedInput`. */
const preToolUseVerdict = (hook: ActiveHook, run: HookRun): PreToolUseVerdict => {
  if (run.exitCode === 2) {
    const reason = reasonOf(run, `blocked by hook ${hook.id}`)
    return { verdict: Verdict.deny(reason), outcome: 'deny', reason }
  }
  if (run.exitCode !== 0)
    return { verdict: Verdict.allow, outcome: 'error', reason: run.failure ?? (run.timedOut ? 'timed out' : `exit ${run.exitCode}: ${reasonOf(run, '')}`) }
  if (Option.isNone(run.output)) return { verdict: Verdict.allow, outcome: 'allow' }
  const output = run.output.value
  const specific = output.hookSpecificOutput
  const reason = specific?.permissionDecisionReason ?? output.reason ?? output.stopReason ?? `hook ${hook.id}`
  if (specific?.permissionDecision === 'deny' || output.decision === 'block' || output.continue === false)
    return { verdict: Verdict.deny(reason), outcome: 'deny', reason }
  if (specific?.permissionDecision === 'ask') return { verdict: Verdict.ask(reason), outcome: 'ask', reason }
  return { verdict: Verdict.allow, outcome: specific?.updatedInput === undefined ? 'allow' : 'rewrite' }
}

const keyOf = (hook: ActiveHook, invocation: Invocation, encoded: Schema.Json) => `${hook.id}|${invocation.correlationId}|${JSON.stringify(encoded)}`

/** `PreToolUse` → an `admit` that runs the hook and a `prepare` that applies its `updatedInput` (without running it twice). */
const preToolUse = (hook: ActiveHook, runtime: HookRuntime): ReadonlyArray<EachContribution> => {
  const participant = runtime.participants === 'agents' ? { match: { participant: 'agent' as const } } : {}
  const guard = (operation: AnyOperation) => (input: (typeof operation)['input']['Type']) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      const encoded = yield* encodedOf(operation.input, input)
      const key = keyOf(hook, invocation, encoded)
      if (runtime.rewrites.get(key)?._tag === 'Admitted') return Verdict.allow
      const run = yield* runtime.run(hook, {
        ...basePayload(invocation, runtime.cwd, 'PreToolUse'),
        tool_name: ClaudeHooks.toolNameOf(operation.id),
        tool_input: ClaudeHooks.toClaudeInput(operation.id, encoded),
        tool_use_id: invocation.correlationId,
      })
      const decided = preToolUseVerdict(hook, run)
      const updated = Option.getOrUndefined(run.output)?.hookSpecificOutput?.updatedInput
      if (decided.verdict._tag === 'Allow' && updated !== undefined) runtime.rewrites.set(key, { _tag: 'Rewrite', input: updated })
      yield* runtime.record({
        at: yield* Clock.currentTimeMillis,
        hook: hook.id,
        event: 'PreToolUse',
        operation: operation.id,
        exitCode: run.exitCode,
        outcome: decided.outcome,
        correlationId: invocation.correlationId,
        ...(decided.reason === undefined ? {} : { reason: decided.reason }),
      })
      if (decided.outcome === 'error') yield* Effect.logWarning(`hook ${hook.id} (${hook.source}) failed and did not block: ${decided.reason ?? ''}`)
      return decided.verdict
    })
  const rewrite = (operation: AnyOperation) => (input: (typeof operation)['input']['Type']) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      const encoded = yield* encodedOf(operation.input, input)
      const cached = runtime.rewrites.get(keyOf(hook, invocation, encoded))
      if (cached?._tag !== 'Rewrite') return input
      const next = ClaudeHooks.fromClaudeInput(operation.id, encoded, cached.input)
      const decoded = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.input))(next).pipe(Effect.option)
      if (Option.isNone(decoded)) {
        yield* Effect.logWarning(`hook ${hook.id} returned an updatedInput ${operation.id} does not accept; the call keeps its input`)
        return input
      }
      // The guard re-runs on the rewritten input (admit after prepare); mark it admitted so the hook does not run again.
      runtime.rewrites.set(keyOf(hook, invocation, next), { _tag: 'Admitted' })
      return decoded.value
    })
  return [
    contributeEach({
      select: operation => ClaudeHooks.matcherSelects(hook.matcher, operation.id),
      build: (operation): Contribution['spec'] => ({ phase: 'admit', name: `${hook.id}-pre`, ...participant, guard: guard(operation) }),
    }),
    contributeEach({
      select: operation => ClaudeHooks.matcherSelects(hook.matcher, operation.id),
      build: (operation): Contribution['spec'] => ({ phase: 'prepare', name: `${hook.id}-rewrite`, band: 'policy', ...participant, map: rewrite(operation) }),
    }),
  ]
}

/** `PostToolUse` → a `finalize` that waits for the hook (or an `observe` when the handler is `async`); the result is never changed. */
const postToolUse = (hook: ActiveHook, runtime: HookRuntime): ReadonlyArray<EachContribution> => {
  const participant = runtime.participants === 'agents' ? { match: { participant: 'agent' as const } } : {}
  const runAfter = (operation: AnyOperation, input: (typeof operation)['input']['Type'], output: (typeof operation)['output']['Type']) =>
    Effect.gen(function* () {
      const invocation = yield* CurrentInvocation
      const encodedInput = yield* encodedOf(operation.input, input)
      const run = yield* runtime.run(hook, {
        ...basePayload(invocation, runtime.cwd, 'PostToolUse'),
        tool_name: ClaudeHooks.toolNameOf(operation.id),
        tool_input: ClaudeHooks.toClaudeInput(operation.id, encodedInput),
        tool_response: yield* encodedOf(operation.output, output),
        tool_use_id: invocation.correlationId,
      })
      const blocked = run.exitCode === 2 || Option.getOrUndefined(run.output)?.decision === 'block'
      const reason = blocked ? (Option.getOrUndefined(run.output)?.reason ?? reasonOf(run, 'blocked')) : undefined
      yield* runtime.record({
        at: yield* Clock.currentTimeMillis,
        hook: hook.id,
        event: 'PostToolUse',
        operation: operation.id,
        exitCode: run.exitCode,
        outcome: run.exitCode === 0 || run.exitCode === 2 ? (blocked ? 'deny' : 'ran') : 'error',
        correlationId: invocation.correlationId,
        ...(reason === undefined ? {} : { reason }),
      })
      // Inside an agent's tool call the agent loop puts these in the tool result, as Claude Code shows them to the model.
      const feedback = yield* ToolFeedback
      const source = `PostToolUse hook ${hook.id}`
      if (reason !== undefined) yield* feedback.add({ source, kind: 'block', text: reason })
      const context = run.exitCode === 0 ? Option.getOrUndefined(run.output)?.hookSpecificOutput?.additionalContext : undefined
      if (context !== undefined && context !== '') yield* feedback.add({ source, kind: 'context', text: context })
    })
  return [
    contributeEach({
      select: operation => ClaudeHooks.matcherSelects(hook.matcher, operation.id),
      build: (operation): Contribution['spec'] =>
        hook.async
          ? {
              phase: 'observe',
              name: `${hook.id}-post`,
              ...participant,
              tap: event => (event._tag === 'Succeeded' ? runAfter(operation, event.input, event.output) : Effect.void),
            }
          : {
              phase: 'finalize',
              name: `${hook.id}-post`,
              band: 'outermost',
              ...participant,
              map: (output, input) => Effect.as(runAfter(operation, input, output), output),
            },
    }),
  ]
}

const PromptInput = Schema.Struct({
  thread: Schema.String,
  parts: Schema.Array(Schema.Struct({ _tag: Schema.String, text: Schema.optionalKey(Schema.String) })),
})
const decodePrompt = Schema.decodeUnknownOption(PromptInput)

/**
 * `UserPromptSubmit` → a `prepare` on `messages.send` from a person: exit 2 refuses the message (stderr is the reason);
 * stdout, or `additionalContext`, is appended to the message as a text part, as Claude Code adds it to the prompt.
 */
const userPromptSubmit = (hook: ActiveHook, runtime: HookRuntime): ReadonlyArray<EachContribution> => [
  contributeEach({
    select: operation => operation.id === 'messages.send',
    build: (): Contribution['spec'] => ({
      phase: 'prepare',
      name: `${hook.id}-prompt`,
      band: 'policy',
      match: { participant: 'human' },
      map: input =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const message = Option.getOrUndefined(decodePrompt(input))
          if (message === undefined) return input
          const prompt = message.parts.flatMap(part => (part.text === undefined ? [] : [part.text])).join('\n')
          const run = yield* runtime.run(hook, { ...basePayload(invocation, runtime.cwd, 'UserPromptSubmit'), session_id: message.thread, prompt })
          const output = Option.getOrUndefined(run.output)
          const blocked = run.exitCode === 2 || output?.decision === 'block' || output?.continue === false
          const reason = blocked ? (output?.reason ?? output?.stopReason ?? reasonOf(run, `blocked by hook ${hook.id}`)) : undefined
          yield* runtime.record({
            at: yield* Clock.currentTimeMillis,
            hook: hook.id,
            event: 'UserPromptSubmit',
            operation: 'messages.send',
            exitCode: run.exitCode,
            outcome: blocked ? 'deny' : run.exitCode === 0 ? 'ran' : 'error',
            correlationId: invocation.correlationId,
            ...(reason === undefined ? {} : { reason }),
          })
          if (blocked)
            return yield* new OperationDenied({
              operationId: 'messages.send',
              reason: reason ?? 'blocked',
              by: `external-hooks/${hook.id}-prompt`,
              hint: `The UserPromptSubmit hook ${hook.id} (${hook.source}) refused the message; change the message, or mao hooks revoke ${hook.id}.`,
            })
          const context = run.exitCode === 0 ? (output?.hookSpecificOutput?.additionalContext ?? (output === undefined ? run.stdout.trim() : '')) : ''
          // The input is the operation's own (erased at the registry); its parts are kept whole, only a text part is added.
          return context === '' ? input : { ...input, parts: [...input.parts, { _tag: 'Text', text: context }] }
        }),
    }),
  }),
]

/**
 * `Stop` → a `finalize` on `agent.stopCheck`, asked when an agent turn is about to stop: exit 2 or `decision: "block"`
 * keeps the turn going with the reason (stderr, or `reason`) as the next input; the agent loop bounds how often.
 */
const stop = (hook: ActiveHook, runtime: HookRuntime): ReadonlyArray<EachContribution> => [
  contributeEach({
    select: operation => operation.id === agentStopCheck.id,
    build: (): Contribution['spec'] => ({
      phase: 'finalize',
      name: `${hook.id}-stop`,
      map: (output, input) =>
        Effect.gen(function* () {
          const check = Option.getOrUndefined(decodeStopCheck(input))
          const answer = Option.getOrUndefined(decodeStopAnswer(output))
          if (check === undefined || answer === undefined || answer.continue) return output
          const invocation = yield* CurrentInvocation
          const run = yield* runtime.run(hook, {
            ...basePayload(invocation, runtime.cwd, 'Stop'),
            session_id: check.threadId,
            stop_hook_active: check.stopHookActive,
          })
          const hookOutput = Option.getOrUndefined(run.output)
          const blocked = run.exitCode === 2 || (run.exitCode === 0 && hookOutput?.decision === 'block')
          const reason = blocked ? (hookOutput?.reason ?? reasonOf(run, `the Stop hook ${hook.id} asked to continue`)) : undefined
          yield* runtime.record({
            at: yield* Clock.currentTimeMillis,
            hook: hook.id,
            event: 'Stop',
            operation: agentStopCheck.id,
            exitCode: run.exitCode,
            outcome: blocked ? 'deny' : run.exitCode === 0 ? 'ran' : 'error',
            correlationId: invocation.correlationId,
            ...(reason === undefined ? {} : { reason }),
          })
          return reason === undefined ? output : { continue: true, reason }
        }),
    }),
  }),
]

const decodeStopCheck = Schema.decodeUnknownOption(Schema.Struct({ threadId: Schema.String, stopHookActive: Schema.Boolean }))
const decodeStopAnswer = Schema.decodeUnknownOption(Schema.Struct({ continue: Schema.Boolean }))

/** `SessionStart` (a new thread) → an observer: it runs after the fact and changes nothing. */
const lifecycle = (hook: ActiveHook, runtime: HookRuntime, operationId: 'threads.create'): ReadonlyArray<EachContribution> => [
  contributeEach({
    select: operation => operation.id === operationId,
    build: (operation): Contribution['spec'] => ({
      phase: 'observe',
      name: `${hook.id}-start`,
      tap: event =>
        event._tag !== 'Succeeded'
          ? Effect.void
          : Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const output = yield* encodedOf(operation.output, event.output)
              const record = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))(output)) ?? {}
              const thread = typeof record['id'] === 'string' ? record['id'] : invocation.scope['thread']
              const payload = {
                ...basePayload(invocation, runtime.cwd, 'SessionStart'),
                source: 'startup',
                ...(thread === undefined ? {} : { session_id: thread }),
              }
              const run = yield* runtime.run(hook, payload)
              yield* runtime.record({
                at: yield* Clock.currentTimeMillis,
                hook: hook.id,
                event: hook.event,
                operation: operation.id,
                exitCode: run.exitCode,
                outcome: run.exitCode === 0 ? 'ran' : 'error',
                correlationId: invocation.correlationId,
              })
            }),
    }),
  }),
]

/** The typed contributions one hook becomes; `explain` lists them as `external-hooks/<id>-<role>`. */
const contributionsOf = (hook: ActiveHook, runtime: HookRuntime): ReadonlyArray<EachContribution> => {
  switch (hook.event) {
    case 'PreToolUse':
      return preToolUse(hook, runtime)
    case 'PostToolUse':
      return postToolUse(hook, runtime)
    case 'UserPromptSubmit':
      return userPromptSubmit(hook, runtime)
    case 'SessionStart':
      return lifecycle(hook, runtime, 'threads.create')
    case 'Stop':
      return stop(hook, runtime)
  }
}

/** The phases a hook takes, as `hooks.list` shows them. */
const phasesOf = (hook: Pick<ActiveHook, 'event' | 'async'>): ReadonlyArray<string> => {
  switch (hook.event) {
    case 'PreToolUse':
      return ['admit', 'prepare']
    case 'PostToolUse':
      return [hook.async ? 'observe' : 'finalize']
    case 'UserPromptSubmit':
      return ['prepare']
    case 'SessionStart':
    case 'Stop':
      return ['observe']
  }
}

/** The contributions a hook becomes, the phases they take, and the cache that lets admit and prepare share one run. */
export class HookContributions {
  static readonly of = contributionsOf
  static readonly phasesOf = phasesOf
  static readonly rewriteCache = makeRewriteCache
}
