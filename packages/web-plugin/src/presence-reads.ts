import type { KernelClient } from './client.ts'
import { Stream } from 'effect'

/**
 * Where a presenter's replay playhead is, as a reader may see it (`presence.whereabouts`). The replay a panel draws follows
 * a presenter with it, and `presence` reaches `agent-loop`, which depends on `threads`, so the replay that now lives in
 * `plugins/threads` cannot read the contract itself without a workspace cycle; the page can and names the view at boot
 * (`apps/web/src/web/shell/presence-reads.ts`), the `page-registry` shape.
 */

/** One move of a participant's playhead: the thread it replays, and the marker it reached there. */
interface PresenterMove {
  readonly thread: string
  readonly anchor: string
}

/** The playhead moves a reader may see. */
export interface PresenceReads {
  /**
   * Each move of `participant`'s playhead, as this reader may see it: a thread the reader cannot read, or a participant
   * that replays nothing, sends none. A follow the server refuses ends quietly.
   */
  moves(input: { readonly participant: string }): Stream.Stream<PresenterMove, never, KernelClient>
}

const missing: PresenceReads = { moves: () => Stream.empty }

let view: PresenceReads = missing

/** The moves as a replay reads them, named by the shell at boot (`apps/web/src/web/shell/presence-reads.ts`). */
export const presenceReads = {
  of: (): PresenceReads => view,
  provide: (next: PresenceReads): void => {
    view = next
  },
}
