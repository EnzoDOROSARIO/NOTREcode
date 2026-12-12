import { presenceWhereabouts } from '@notrecode/presence/contracts'
import { Effect, Option, Queue, Stream } from 'effect'
import { KernelClient } from '../kernel-client.ts'

/**
 * Follow mode (M2, D2/D3): the focused thread panel tracks where one participant is. Loaded with the first follow,
 * never with the page. Figma's observation mode, Zed's and Live Share's follow: the follower's own key, wheel or press
 * stops it at once; the follower's layout is never touched (the shell switches the focused tab's thread only).
 */

/**
 * What follow mode hears, as data the shell turns into its own messages: this module imports nothing of the shell, so
 * loading it lazily splits no shared chunk out of the page's entry.
 */
export type FollowHeard =
  | { readonly _tag: 'Moved'; readonly thread: string | null; readonly panel: string | null; readonly anchor: string | null }
  | { readonly _tag: 'Stopped' }

const stopped: FollowHeard = { _tag: 'Stopped' }

/** The inputs that are the follower acting for itself: anything but a programmatic scroll. */
const ownInputs = ['keydown', 'wheel', 'pointerdown', 'touchstart'] as const

/**
 * Whether an input ends following: Escape always does; a press or key on a follow control (an avatar, the frame's Stop,
 * marked `data-follow-control`) does not, since that control decides itself — another avatar follows them instead, the
 * followed one's second press stops; anything else is the follower acting for itself (Figma, tldraw).
 */
const endsFollow = (event: Event, target: EventTarget | null): boolean => {
  if (event instanceof KeyboardEvent && event.key === 'Escape') return true
  return !(target instanceof Element && target.closest('[data-follow-control]') !== null)
}

const interrupted = Stream.callback<FollowHeard>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const stop = (event: Event) => {
        if (endsFollow(event, event.target)) Queue.offerUnsafe(queue, stopped)
      }
      for (const name of ownInputs) globalThis.addEventListener(name, stop, { capture: true, passive: true })
      return stop
    }),
    stop =>
      Effect.sync(() => {
        for (const name of ownInputs) globalThis.removeEventListener(name, stop, { capture: true })
      }),
  ),
).pipe(Stream.take(1))

/** Where `participant` goes, as the shell's messages, and the follower's first own input, which ends it. */
const followStream = (participant: string) =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        Stream.merge(
          client.stream(presenceWhereabouts, { participant }).pipe(
            Stream.map((where): FollowHeard => ({
              _tag: 'Moved',
              thread: where.thread,
              panel: where.focus?.panel ?? null,
              anchor: where.focus?.anchor ?? null,
            })),
            // A follow the server refuses or drops ends like an own input: the frame goes.
            Stream.catch(() => Stream.make(stopped)),
          ),
          interrupted,
        ),
      ),
    ),
  )

/** The row of `messageId` in the focused thread, once it is drawn (a thread just switched to is still loading). */
const rowOf = (messageId: string) => {
  const scroller = document.getElementById('thread-scroll')
  return scroller === null ? null : scroller.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
}

const drawn = (messageId: string) =>
  Effect.callback<Element>(resume => {
    const found = rowOf(messageId)
    if (found !== null) return resume(Effect.succeed(found))
    const observer = new MutationObserver(() => {
      const row = rowOf(messageId)
      if (row === null) return
      observer.disconnect()
      resume(Effect.succeed(row))
    })
    observer.observe(document.body, { subtree: true, childList: true })
    return Effect.sync(() => observer.disconnect())
  })

/** Scrolls the followed message to the top of the focused thread, as the person followed sees it there. */
const revealFollowed = (messageId: string) =>
  drawn(messageId).pipe(
    // A row that never comes (history trimmed, the thread failed to load) gives up rather than waiting for ever.
    Effect.timeoutOption('5 seconds'),
    Effect.map(Option.map(row => row.scrollIntoView({ block: 'start' }))),
    Effect.asVoid,
  )

/** Follow mode's three parts: what it hears, which inputs end it, and the scroll to the followed message. */
export class Follow {
  static readonly track = followStream
  static readonly ends = endsFollow
  static readonly reveal = revealFollowed
}
