/**
 * The CLI turns this process follows through a keeper, by run, and whether this process handed them over. One registry per
 * process, shared by every runtime of this package: a server that hands its port to a successor marks them all
 * (`agent.external.handover`), and each turn's scope then detaches from its keeper instead of stopping its CLI.
 */
const turns = new Map<string, { handedOver: boolean }>()

export const KeeperTurns = {
  hold: (runId: string) => void turns.set(runId, { handedOver: false }),
  release: (runId: string) => void turns.delete(runId),
  handedOver: (runId: string) => turns.get(runId)?.handedOver === true,
  /** Marks every followed turn as handed over and names them, so the draining server stops waiting for them. */
  handOver: (): ReadonlyArray<string> => {
    for (const turn of turns.values()) turn.handedOver = true
    return [...turns.keys()].sort()
  },
} as const
