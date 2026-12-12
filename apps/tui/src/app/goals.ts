import type { Goal } from '@notrecode/goals/contracts'

/** What a person can do to a goal from the terminal. The chip, the palette row and the slash command all ask this one. */
export type GoalAction = 'pause' | 'resume'

/** The shortest evidence `goals.complete` takes (`Statement` in `plugins/goals/src/contracts.ts`): a word is not proof. */
export const minEvidenceLength = 12

/**
 * A paused goal resumes and an active one pauses; a blocked, complete or missing goal takes neither (as on the web).
 * Completing is not a phase of its own: any goal with work left can be completed, and it is the person who types the
 * evidence that proves it.
 */
export class GoalActions {
  static readonly of = (goal: Goal | null): GoalAction | null => {
    if (goal === null) return null
    if (goal.phase === 'active') return 'pause'
    if (goal.phase === 'paused') return 'resume'
    return null
  }

  /** Whether `goals.complete` has anything to do: every phase but `complete` itself. */
  static readonly canComplete = (goal: Goal | null): boolean => goal !== null && goal.phase !== 'complete'
}
