import { Effect } from 'effect'
import { WorkflowInvalid, type WorkflowStep } from './contracts.ts'

/** One layer of steps that can run together: every step of a layer waits only for the layers before it. */
export interface WorkflowPlan {
  readonly layers: ReadonlyArray<ReadonlyArray<WorkflowStep>>
}

/** `{{steps.<id>.answer}}`: the only thing a prompt may embed, and only for a step it dependsOn. */
const answerPlaceholder = /\{\{steps\.([A-Za-z0-9][A-Za-z0-9_-]*)\.answer\}\}/gu

const placeholdersOf = (prompt: string): ReadonlyArray<string> => [...prompt.matchAll(answerPlaceholder)].map(match => match[1] ?? '')

const invalid = (message: string, hint: string) => new WorkflowInvalid({ message, hint })

/**
 * The cycle a set of steps still holds, as `a → b → a`: from the first step left, follow the dependency it is waiting
 * for until one repeats.
 */
const cycleOf = (steps: ReadonlyArray<WorkflowStep>): ReadonlyArray<string> => {
  const byId = new Map(steps.map(step => [step.id, step]))
  const walked: Array<string> = []
  const seen = new Map<string, number>()
  let current = steps.at(0)?.id
  while (current !== undefined) {
    const repeated = seen.get(current)
    if (repeated !== undefined) return [...walked.slice(repeated), current]
    seen.set(current, walked.length)
    walked.push(current)
    const step = byId.get(current)
    current = step === undefined ? undefined : (step.dependsOn ?? []).find(dependency => byId.has(dependency))
  }
  return walked
}

/** The shape check: ids are unique, every dependency is a step of this workflow, and a prompt only reads an answer it declared. */
const shapeProblemOf = (steps: ReadonlyArray<WorkflowStep>): WorkflowInvalid | undefined => {
  const byId = new Map<string, WorkflowStep>()
  for (const step of steps) {
    if (byId.has(step.id)) return invalid(`two steps share the id ${step.id}`, 'Give every step its own id: dependsOn and {{steps.<id>.answer}} name it.')
    byId.set(step.id, step)
  }
  for (const step of steps) {
    for (const dependency of step.dependsOn ?? [])
      if (!byId.has(dependency))
        return invalid(
          `step ${step.id} depends on ${dependency}, which is not a step of this workflow`,
          `Name a step id from steps, or drop ${dependency} from ${step.id}’s dependsOn.`,
        )
    for (const embedded of placeholdersOf(step.prompt))
      if (!(step.dependsOn ?? []).includes(embedded))
        return invalid(
          `step ${step.id} embeds {{steps.${embedded}.answer}} but does not depend on ${embedded}`,
          `Add ${embedded} to ${step.id}’s dependsOn, so its answer exists before ${step.id} starts.`,
        )
  }
  return undefined
}

/**
 * The workflow as layers: a step is ready when every step it dependsOn sits in an earlier layer. A plan that cannot
 * finish is a `WorkflowInvalid`, so the caller never starts a workflow that would stall.
 */
const planOf = (steps: ReadonlyArray<WorkflowStep>): WorkflowPlan | WorkflowInvalid => {
  const problem = shapeProblemOf(steps)
  if (problem !== undefined) return problem
  const layers: Array<ReadonlyArray<WorkflowStep>> = []
  const finished = new Set<string>()
  let remaining: ReadonlyArray<WorkflowStep> = steps
  while (remaining.length > 0) {
    const ready = remaining.filter(step => (step.dependsOn ?? []).every(dependency => finished.has(dependency)))
    if (ready.length === 0)
      return invalid(
        `workflow steps form a cycle: ${cycleOf(remaining).join(' → ')}`,
        'Remove one dependsOn, so every step can start once the steps before it finished.',
      )
    const readyIds = new Set(ready.map(step => step.id))
    for (const id of readyIds) finished.add(id)
    remaining = remaining.filter(step => !readyIds.has(step.id))
    layers.push(ready)
  }
  return { layers }
}

export const plan = (input: { readonly steps: ReadonlyArray<WorkflowStep> }): Effect.Effect<WorkflowPlan, WorkflowInvalid> => {
  const planned = planOf(input.steps)
  return planned instanceof WorkflowInvalid ? Effect.fail(planned) : Effect.succeed(planned)
}

/** The step's prompt with every `{{steps.<id>.answer}}` replaced by that step's answer (empty when it left none). */
export const renderPrompt = (step: WorkflowStep, answers: ReadonlyMap<string, string>): string =>
  step.prompt.replace(answerPlaceholder, (_match: string, id: string) => answers.get(id) ?? '')
