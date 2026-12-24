import type { TurnState } from '../contracts.ts'

const kinds = { answered: 'Answered', edited: 'Edited files', commands: 'Ran commands', tools: 'Used tools' } satisfies Record<TurnState, string>

/**
 * What a turn did, in words: a failure outranks a question, which outranks the tools the answer called. It lives apart
 * from the marks (`rail-buckets.ts`) because the panel names its turns with the first load and the marks come after it.
 */
export const turnKind = (turn: { readonly state: TurnState; readonly failed: boolean; readonly question: boolean }): string => {
  if (turn.failed) return 'Error'
  return turn.question ? 'Asked a question' : kinds[turn.state]
}
