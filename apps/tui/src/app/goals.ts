import type { Goal } from '@maocode/goals/contracts'

/** What a person can do to a goal from the terminal. The chip, the palette row and the slash command all ask this one. */
export type GoalAction = 'pause' | 'resume'

/** A paused goal resumes and an active one pauses; a blocked, complete or missing goal takes neither (as on the web). */
export class GoalActions {
  static readonly of = (goal: Goal | null): GoalAction | null => {
    if (goal === null) return null
    if (goal.phase === 'active') return 'pause'
    if (goal.phase === 'paused') return 'resume'
    return null
  }
}
