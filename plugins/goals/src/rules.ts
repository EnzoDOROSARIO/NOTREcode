import type { Message } from '@maocode/threads/contracts'

/**
 * The decisions of the goal state machine that need no I/O, so they are tested on their own: the round prompt, the stall
 * rule (ported from `@dshfiles/goal-stall-guard` `src/stall.ts`, MIT) and the blocked rule (DSH's
 * `blockedAfterConsecutiveRounds`, `@deepseek-ai/dsh-tool-goal`, MIT).
 */

/** The message kind a round prompt carries, so a UI or a stall check can tell a round from a person's message. */
const roundPartKind = 'goals.round'

const roundPrompt = (input: { readonly objective: string; readonly round: number; readonly maxRounds: number; readonly blockedAfterRounds: number }): string =>
  [
    '<goal_round>',
    `Goal: ${input.objective}`,
    `Round: ${input.round}/${input.maxRounds}`,
    'Keep working toward the goal from where the thread stands.',
    'If goals_complete is not among your tools, load the goal tools first with tools_search { "query": "select:goals.complete,goals.block,goals.extend,goals.get" }.',
    'When every requirement is met and verified, call goals_complete with concrete evidence.',
    `Call goals_block only when the same blocking condition persisted for ${input.blockedAfterRounds} consecutive rounds; difficulty or remaining work is not a block.`,
    'Call goals_extend only on the last round, when real work remains.',
    '</goal_round>',
  ].join('\n')

/**
 * What a round produced, as one comparable string: its text and its tool calls in order. Two rounds that said and did
 * exactly the same thing are one round repeated, and an empty round has no signal at all.
 */
const roundOutput = (messages: ReadonlyArray<Message>) => {
  const signals: Array<string> = []
  for (const message of messages)
    for (const part of message.parts) {
      if (part._tag === 'Text' && part.text.trim() !== '') signals.push(`text:${part.text.trim()}`)
      if (part._tag === 'ToolCall') signals.push(`tool:${part.tool}:${JSON.stringify(part.input)}`)
    }
  return { fingerprint: fnv1a(signals.join('\n')), signals: signals.length }
}

const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0
  return `${text.length}:${hash.toString(16)}`
}

/**
 * A round is idle when it produced nothing, or exactly what the previous round produced. `stalled` once `threshold`
 * idle rounds ran back to back. One idle round is ordinary provider noise; the default threshold is 3.
 */
const accountRound = (input: {
  readonly previousFingerprint: string | null
  readonly idleRounds: number
  readonly output: { readonly fingerprint: string; readonly signals: number }
  readonly threshold: number
}) => {
  const idle = input.output.signals === 0 || input.output.fingerprint === input.previousFingerprint
  const idleRounds = idle ? input.idleRounds + 1 : 0
  return { idle, idleRounds, stalled: idle && idleRounds >= input.threshold }
}

/** How a stalled goal may ask for a second opinion before pausing: `off`, or `decide` to ask `decide.ask` once per stall. */
const stallAdviceModes = ['off', 'decide'] as const
type StallAdvice = (typeof stallAdviceModes)[number]

/**
 * Whether this round asks a judge whether the goal really stalled. Only the round that first reaches the threshold asks,
 * so a goal is deferred at most once per stall episode (a resume resets the idle count), and the round after it stalls
 * even when the judge keeps saying progress: the advice moves a stall by one round, it never lifts it. The hard cap is
 * untouched — the continuation still blocks a goal whose rounds ran out.
 */
const stallAdviceDue = (input: { readonly advice: StallAdvice; readonly idleRounds: number; readonly threshold: number }) =>
  input.advice === 'decide' && input.idleRounds === input.threshold

/**
 * An agent's block report counts once per round and only in consecutive rounds: a report in round 4 after one in
 * round 2 starts again at 1. The goal blocks once `needed` consecutive rounds reported.
 */
const reportBlock = (input: { readonly round: number; readonly lastReportRound: number | null; readonly reports: number; readonly needed: number }) => {
  const reports = input.lastReportRound === input.round ? input.reports : input.lastReportRound === input.round - 1 ? input.reports + 1 : 1
  return { reports, blocked: reports >= input.needed }
}

/**
 * An agent completes its own active goal, or one that stopped only because its rounds ran out (goal-stall-guard's
 * `complete_blocked_goal`). A goal a person paused or blocked, or one paused by a stall, a budget or an interrupt, waits
 * for a person: the agent's evidence does not excuse the decision that stopped it.
 */
const agentMayComplete = (goal: { readonly phase: string; readonly reason: { readonly code: string } | null }) =>
  goal.phase === 'active' || (goal.phase === 'blocked' && goal.reason?.code === 'round-limit')

/** Why a goal stalled; a run of failed rounds (an empty provider answer retried into a failure) names the last failure. */
const stallMessage = (input: { readonly idleRounds: number; readonly failure: string | null }) =>
  input.failure === null
    ? `${input.idleRounds} rounds in a row produced no new messages, evidence or diff`
    : `${input.idleRounds} rounds in a row produced nothing new; the last one failed: ${input.failure.slice(0, 300)}. Check the model route (mao models list) before resuming`

/** The goal state machine's pure decisions, in one place: the round prompt, what a round produced, the stall and block rules. */
export class GoalRules {
  static readonly agentMayComplete = agentMayComplete
  static readonly stallMessage = stallMessage
  static readonly roundPartKind = roundPartKind
  static readonly roundPrompt = roundPrompt
  static readonly roundOutput = roundOutput
  static readonly accountRound = accountRound
  static readonly stallAdviceModes = stallAdviceModes
  static readonly stallAdviceDue = stallAdviceDue
  static readonly reportBlock = reportBlock
}
