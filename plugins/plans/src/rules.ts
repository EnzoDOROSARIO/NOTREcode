import type { Participant } from '@maocode/kernel'
import { approvalReasons, PlanIdInvalid, type PlanDefinition, PlansRefused, type PlanStepView, PlanKeys, type Step } from './contracts.ts'

/**
 * The plan decisions that need no I/O, tested on their own: why a gate is refused, what a todo list promotes to, how a
 * journal projects onto steps, and who may approve a step. The engine (rounds, stall, conditions) is the step runner's.
 */

/** What a refusal names so the planner can fix the plan it drafted. */
const approvalReasonHint = `Name why a person decides, with \`reason\` from ${approvalReasons.join(', ')}: ask a person only for a destructive, production, money, secrets or permission action, or when the user asked to review the work.`

/**
 * A plan step that waits for a person must say why, from the fixed list: a gate without a reason is an agent asking for a
 * rubber stamp, which is exactly what the rule against rare-but-meaningless gates forbids. Returns the refusal for the
 * first offending step, else null.
 */
const approvalRefusalOf = (plan: PlanDefinition): PlansRefused | null => {
  for (const step of plan.steps) {
    if (step.condition._tag !== 'Approval') continue
    if (step.condition.reason === undefined)
      return new PlansRefused({
        message: `step ${step.key} waits for a person without saying why`,
        hint: approvalReasonHint,
      })
  }
  return null
}

/** Two steps sharing a key: it is the journal key their rounds, receipt and approval are stored under. */
const duplicateKeyRefusalOf = (plan: PlanDefinition): PlansRefused | null => {
  const seen = new Set<string>()
  for (const step of plan.steps) {
    if (seen.has(step.key))
      return new PlansRefused({
        message: `two steps share the key ${step.key}`,
        hint: 'Give every step its own `key`: it is the journal key its rounds, receipt and approval are stored under.',
      })
    seen.add(step.key)
  }
  return null
}

/** A step that neither does work nor waits for anything: nothing could ever prove it done. */
const emptyStepRefusalOf = (plan: PlanDefinition): PlansRefused | null => {
  for (const step of plan.steps) {
    if (step.do === undefined && step.run === undefined && step.condition._tag !== 'Approval' && step.condition._tag !== 'Event')
      return new PlansRefused({
        message: `step ${step.key} does nothing and waits for nothing`,
        hint: 'A step needs `do` (an instruction), `run` (declarative work), an `Approval` or an `Event` condition to have something to check.',
      })
  }
  return null
}

/** Every refusal a drafted plan passes before anything spends, in the order a planner can fix them. */
const refusalOf = (plan: PlanDefinition): PlansRefused | null => approvalRefusalOf(plan) ?? duplicateKeyRefusalOf(plan) ?? emptyStepRefusalOf(plan)

/** A step key from a todo's content: the first words, lower-cased, with everything else folded to dashes. */
const stepKeyOf = (content: string, index: number): string => {
  const slug = content
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 48)
    .replace(/-+$/u, '')
  return `${slug === '' ? 'todo' : slug}-${index + 1}`
}

/**
 * `stepsFrom: 'todos'`: each item still open becomes one step, its own instruction, judged against its own text. A
 * completed item is left out (its work is done), and a plan of no open item is refused by the caller.
 */
const stepsFromTodos = (input: {
  readonly title: string
  readonly steps: ReadonlyArray<{ readonly content: string; readonly status: string }>
}): PlanDefinition | undefined => {
  const open = input.steps.filter(step => step.status !== 'completed')
  const [first, ...rest] = open
  if (first === undefined) return undefined
  const stepOf = (step: { readonly content: string }, index: number): Step => ({
    key: stepKeyOf(step.content, index),
    title: step.content.slice(0, 200),
    do: step.content,
    condition: { _tag: 'Judge', criteria: `The work this step describes is done and verified: ${step.content}` },
  })
  return { title: input.title, steps: [stepOf(first, 0), ...rest.map((step, index) => stepOf(step, index + 1))] }
}

/** How far one step got, read off the journal and the run: nothing is invented for a step the journal does not hold. */
const stepStateOf = (input: { readonly rounds: number; readonly isLast: boolean; readonly runState: string }): PlanStepView['state'] => {
  if (input.rounds === 0) return 'pending'
  if (!input.isLast) return 'passed'
  if (input.runState === 'completed') return 'passed'
  if (input.runState === 'failed' || input.runState === 'cancelled') return 'failed'
  if (input.runState === 'waiting' || input.runState === 'waitingApproval') return 'waiting'
  return 'running'
}

/**
 * The journal projected onto the plan's steps. A step whose round is journaled is `passed` once the run got past it; the
 * last one reads `running`, `waiting` or `waitingApproval` from the run itself, and `failed` when the run failed or was
 * cancelled on it.
 */
const stepViews = (input: {
  readonly definition: PlanDefinition
  readonly activities: ReadonlyArray<{ readonly name: string; readonly committedAt: number }>
  readonly state: string
}): ReadonlyArray<PlanStepView> => {
  const reached = (step: Step) => {
    const name = PlanKeys.stepActivityOf(step.key)
    return input.activities.filter(activity => activity.name === name || activity.name.startsWith(`${name}:`))
  }
  const last = input.definition.steps.findLastIndex(step => reached(step).length > 0)
  return input.definition.steps.map((step, index) => {
    const rounds = reached(step)
    return {
      key: step.key,
      title: step.title ?? null,
      condition: step.condition,
      state: stepStateOf({ rounds: rounds.length, isLast: index === last, runState: input.state }),
      rounds: rounds.length,
      receiptId: null,
    }
  })
}

/** Who may answer the gate a step waits on: the plan's owner, plus the participants the step names. */
const approversOf = (input: { readonly owner: string; readonly step: Step }): ReadonlyArray<string> => {
  const named = input.step.condition._tag === 'Approval' ? (input.step.condition.by ?? []) : []
  return [...new Set([input.owner, ...named])]
}

/**
 * The approval rule, in one place: a person decides, one of the step's approvers, and never whoever did the step's work.
 * An agent, bot or service is not a person even when it acts on a person's behalf: the point of a gate is a human
 * answer, and the plan's own work must not sign it off.
 */
const mayApprove = (input: {
  readonly participant: Participant
  readonly owner: string
  readonly approvers: ReadonlyArray<string>
  /** Participants whose work this step did (the agent rounds, the run's actor): never approvers. */
  readonly workers: ReadonlyArray<string>
}): PlansRefused | null => {
  const id = input.participant.id
  if (input.participant.kind !== 'human')
    return new PlansRefused({
      message: `only a person may decide a plan gate (${id} is ${input.participant.kind})`,
      hint: 'Tell the user what the step needs decided and let them approve it (`mao plans approve`).',
    })
  if (input.workers.includes(id))
    return new PlansRefused({
      message: `${id} did this step’s work and cannot approve it`,
      hint: 'Ask another approver: the plan’s owner, or a participant the step names in `by`.',
    })
  if (!input.approvers.includes(id))
    return new PlansRefused({
      message: `${id} is not an approver of this step`,
      hint: `Approvers are the plan’s owner (${input.owner}) and the participants the step names in \`by\`. Ask one of them.`,
    })
  return null
}

/** A prefix that names no plan: too short to look up, or ambiguous. Shared by every command that takes a plan id. */
const planIdInvalid = (input: {
  readonly id: string
  readonly reason: 'too-short' | 'ambiguous'
  readonly matches: ReadonlyArray<string>
  readonly minPrefix: number
}): PlanIdInvalid =>
  input.reason === 'too-short'
    ? new PlanIdInvalid({
        id: input.id,
        reason: 'too-short',
        matches: [],
        message: `plan id ${input.id} is too short to name one plan`,
        hint: `Pass at least the first ${input.minPrefix} characters \`mao plans list\` prints, or the full id.`,
      })
    : new PlanIdInvalid({
        id: input.id,
        reason: 'ambiguous',
        matches: [...input.matches],
        message: `plan id ${input.id} matches ${input.matches.length} plans`,
        hint: `Pass a longer prefix or the full id: ${input.matches.join(', ')}.`,
      })

/** The plan rules a caller or a test reaches: the gate's reason, the draft's refusals, the projection and the approvers. */
export class PlanRules {
  static readonly approvalReasonHint = approvalReasonHint
  static readonly approvalRefusalOf = approvalRefusalOf
  static readonly duplicateKeyRefusalOf = duplicateKeyRefusalOf
  static readonly emptyStepRefusalOf = emptyStepRefusalOf
  static readonly refusalOf = refusalOf
  static readonly stepsFromTodos = stepsFromTodos
  static readonly stepStateOf = stepStateOf
  static readonly stepViews = stepViews
  static readonly approversOf = approversOf
  static readonly mayApprove = mayApprove
  static readonly planIdInvalid = planIdInvalid
}
