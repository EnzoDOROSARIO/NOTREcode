import { presenceReads } from '@notrecode/web-plugin/presence-reads'
import { Stream } from 'effect'

/**
 * Where a presenter's replay playhead is, in this thread: `presence.whereabouts` filtered to the thread the follow reads
 * (`@notrecode/web-plugin/presence-reads`, the page's view — the presence contract reaches `threads` through
 * `agent-loop`, so the replay reads it through the page). Loaded with the first follow of someone who replays, never with
 * the page. A follow the server refuses ends quietly: the replay stays where it is.
 */
export const presenterMoves = (input: { readonly participant: string; readonly threadId: string }) =>
  presenceReads
    .of()
    .moves({ participant: input.participant })
    .pipe(
      Stream.filter(move => move.thread === input.threadId),
      Stream.map(move => move.anchor),
      Stream.changes,
      Stream.catch(() => Stream.empty),
    )
