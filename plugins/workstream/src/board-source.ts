import { makeSharedReads } from '@notrecode/kernel/shared-reads'
import { Effect } from 'effect'

export interface BoardSourceInput {
  readonly root: string
  readonly jj: boolean
  readonly since: number
  readonly changelog: boolean
  /**
   * The clock the calling read took before its own reads (`boardHistory.mark`): a read made after a wait counts a refresh that
   * started after it as current. Only that read carries it, so the shared reads before a wait stay shared.
   */
  readonly asked?: number | undefined
}

export const makeBoardSource = Effect.fn('workstream board source make')(function* <A, R>(load: (input: BoardSourceInput) => Effect.Effect<A, never, R>) {
  const reads = yield* makeSharedReads<A, never>()

  return (input: BoardSourceInput) => {
    const key = JSON.stringify([input.root, input.jj, input.changelog ? input.since : null, input.asked ?? null])

    return reads.same(key, load(input))
  }
})
