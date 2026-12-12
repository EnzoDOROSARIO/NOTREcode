/**
 * The CLI turns this process follows through a keeper, by keeper, and whether this process handed them over. One registry
 * per process, shared by every runtime of this package: a server that hands its port to a successor marks them all
 * (`agent.external.handover`), and each turn's scope then detaches from its keeper instead of stopping its CLI. A warm
 * session's keeper is named after the session, not the run: the run is kept beside it, since the draining server waits
 * on runs.
 */
const turns = new Map<string, { readonly runId: string; handedOver: boolean }>()

export const KeeperTurns = {
  hold: (turn: { readonly keeperId: string; readonly runId: string }) => void turns.set(turn.keeperId, { runId: turn.runId, handedOver: false }),
  release: (keeperId: string) => void turns.delete(keeperId),
  handedOver: (keeperId: string) => turns.get(keeperId)?.handedOver === true,
  /** Marks every followed turn as handed over and names their runs, so the draining server stops waiting for them. */
  handOver: (): ReadonlyArray<string> => {
    for (const turn of turns.values()) turn.handedOver = true
    return [...turns.values()].map(turn => turn.runId).sort()
  },
} as const
