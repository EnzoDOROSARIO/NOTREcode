import { Effect } from 'effect'

export const bisectLanding = <Member, Error, Requirements>(options: {
  readonly members: readonly Member[]
  readonly attempt: (members: readonly Member[]) => Effect.Effect<'pushed' | 'failed', Error, Requirements>
}): Effect.Effect<readonly { readonly member: Member; readonly verdict: 'pushed' | 'failed' }[], Error, Requirements> => {
  const land = Effect.fn('fleet.landBatch')(function* (
    members: readonly Member[],
  ): Effect.fn.Return<readonly { readonly member: Member; readonly verdict: 'pushed' | 'failed' }[], Error, Requirements> {
    if (members.length === 0) return []
    const verdict = yield* options.attempt(members)
    if (verdict === 'pushed' || members.length === 1) {
      return members.map(member => ({ member, verdict }))
    }
    const half = Math.floor(members.length / 2)
    const left = yield* land(members.slice(0, half))
    const right = yield* land(members.slice(half))

    return [...left, ...right]
  })
  return land(options.members)
}
