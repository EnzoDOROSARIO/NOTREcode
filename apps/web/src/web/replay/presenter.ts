import { presenceWhereabouts } from '@notrecode/presence/contracts'
import { Effect, Stream } from 'effect'
import { KernelClient } from '../kernel-client.ts'

/**
 * Where a presenter's replay playhead is, as this reader may see it: `presence.whereabouts` answers only moves in threads
 * the reader can read, and a presenter replaying publishes `{ panel: 'replay', anchor: <marker id> }` with each heartbeat.
 * Loaded with the first follow of someone who replays, never with the page. A follow the server refuses ends quietly:
 * the replay stays where it is.
 */
export const presenterMoves = (input: { readonly participant: string; readonly threadId: string }) =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        client.stream(presenceWhereabouts, { participant: input.participant }).pipe(
          Stream.map(where => (where.thread === input.threadId && where.focus?.panel === 'replay' ? (where.focus.anchor ?? '') : '')),
          Stream.filter(anchor => anchor !== ''),
          Stream.changes,
          Stream.catch(() => Stream.empty),
        ),
      ),
    ),
  )
