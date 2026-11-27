import type { PatternKind, PatternObservation } from './contracts.ts'

// Adapted from the session miner in dshfiles (same author); these are heuristics, not a shell parser or a policy gate.
const gitHeadMove = /(?:^|[;&|\n])\s*git\s+(?:-C\s+\S+\s+)?(?:reset|checkout|switch|cherry-pick|stash|rebase|commit|merge|pull)\b/u
const jjWrite = /(?:^|[;&|\n])\s*jj\s+(?:(?:-R|--repository)\s+\S+\s+)?(?:new|edit|rebase|describe|squash|abandon|restore|commit)\b/u

export const patternKindOf = (observation: PatternObservation): PatternKind | undefined => {
  switch (observation.kind) {
    case 'short-answer':
      return observation.stopReason === 'stop' && observation.briefSteps >= 3 && observation.completedTodos === 0 && observation.filesChanged <= 2
        ? observation.kind
        : undefined
    case 'wrong-landing':
      return observation.workspace !== observation.ownWorkspace && jjWrite.test(observation.command) ? observation.kind : undefined
    case 'git-head-move':
      return gitHeadMove.test(observation.command) ? observation.kind : undefined
    case 'budget-raise':
      return observation.after > observation.before ? observation.kind : undefined
    case 'stale-expectation':
      return observation.claimedPassing && observation.proof !== 'passed' ? observation.kind : undefined
    case 'paused-goal':
      return observation.state === 'paused' && observation.reason === 'stalled' ? observation.kind : undefined
    case 'failed-gate':
      return observation.exitCode !== 0 ? observation.kind : undefined
    case 'supervision':
      return observation.action !== 'status' ? observation.kind : undefined
    case 'rework':
      return observation.sameTask && observation.failedRun !== observation.successfulRun ? observation.kind : undefined
  }
}
