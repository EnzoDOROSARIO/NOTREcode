import { processState } from '@notrecode/kernel/process-state'

/**
 * The CLI turns this process follows through a keeper, by keeper and by run, and whether this process handed them over.
 * One registry per process, shared by every runtime of this package: a server that hands its port to a successor marks
 * them all (`agent.external.handover`), and each turn's scope then detaches from its keeper instead of stopping its CLI.
 *
 * A warm session's keeper outlives its turns and several turns of one session share it (a live turn beside a wake
 * turn), so the holds are a set per keeper, keyed by run: releasing one turn never drops another's hold or the
 * hand-over mark. A warm session's keeper is named after the session, not the run: the run is kept beside it, since
 * the draining server waits on runs. A plain stop marks the warm sessions only (`warmOnly`): they keep working under
 * their keepers, a `serve` stop then stops them and the next server adopts them (owner, 2026-12-11), while a turn's own
 * keeper still stops its CLI when the server leaves as before.
 */
interface HeldTurn {
  readonly runId: string
  readonly session: boolean
}

interface KeeperHolds {
  /** Every live turn of this process following this keeper, by its run. */
  readonly byRun: Map<string, HeldTurn>
  /** A hand-over marked this keeper: its CLI stays up past this process until the successor takes it. Sticky. */
  handedOver: boolean
}

const held = processState({
  key: '@notrecode/agent-runtimes/keeper/turns#held',
  make: () => new Map<string, KeeperHolds>(),
})

export const KeeperTurns = {
  hold: (turn: { readonly keeperId: string; readonly runId: string; readonly session?: boolean }) => {
    const keeper = held.get(turn.keeperId) ?? { byRun: new Map<string, HeldTurn>(), handedOver: false }
    keeper.byRun.set(turn.runId, { runId: turn.runId, session: turn.session === true })
    held.set(turn.keeperId, keeper)
  },
  /** This turn left its keeper: only its own hold goes; a hand-over mark stays until the process exits. */
  release: (turn: { readonly keeperId: string; readonly runId: string }) => {
    const keeper = held.get(turn.keeperId)
    if (keeper === undefined) return
    keeper.byRun.delete(turn.runId)
    if (keeper.byRun.size === 0 && !keeper.handedOver) held.delete(turn.keeperId)
  },
  /**
   * Whether a turn leaving its keeper must leave the CLI running: this keeper was handed over, or another turn of
   * this process still follows it (a session keeper shared by a live turn and a wake turn). Without either, the
   * leaving turn stops its own CLI, so none leaks.
   */
  keepAlive: (keeperId: string, runId: string) => {
    const keeper = held.get(keeperId)
    if (keeper === undefined) return false
    if (keeper.handedOver) return true
    for (const id of keeper.byRun.keys()) if (id !== runId) return true
    return false
  },
  /** Whether a hand-over marked this keeper. */
  handedOver: (keeperId: string) => held.get(keeperId)?.handedOver === true,
  /**
   * Marks every live turn of every keeper this process follows as handed over and names their runs, so the draining
   * server stops waiting for them. With `warmOnly`, only a warm session's turns are marked (a plain stop: their keepers
   * keep the CLIs, a turn's own keeper stops its CLI when the server leaves as before).
   */
  handOver: (options: { readonly warmOnly?: boolean } = {}): ReadonlyArray<string> => {
    const marked: Array<string> = []
    for (const keeper of held.values()) {
      let markedKeeper = false
      for (const turn of keeper.byRun.values()) {
        if (options.warmOnly === true && !turn.session) continue
        markedKeeper = true
        marked.push(turn.runId)
      }
      if (markedKeeper) keeper.handedOver = true
    }
    return marked.sort()
  },
} as const
