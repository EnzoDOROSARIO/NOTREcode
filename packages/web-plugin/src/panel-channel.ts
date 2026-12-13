import { Effect, Stream, SubscriptionRef } from 'effect'

/**
 * The facts a part of the shell root publishes for the child component it draws, one channel per panel: two thread tabs
 * each draw their own composer, so a single page channel (`shell-channel.ts`) would hand one tab the other's draft. A
 * child is made once with its props (`shell/children.ts` keeps one per entry and params), so a fact the part changes
 * later arrives here instead of through a new child, which would throw away the component's caret and focus
 * (`plans/30-effect-ui.md`, phase 3).
 */
interface PanelChannel<A> {
  /** The facts right now: an island reads this at init, before its subscription's first emission. */
  readonly current: () => A
  /** The current facts on subscribe, then every distinct set the view publishes. */
  readonly changes: Stream.Stream<A>
  /** Publishes the facts the view just drew with; the same facts again publish nothing. */
  readonly publish: (next: A) => void
}

export interface PanelChannels<A> {
  /** The channel of one panel, made on first use with the empty facts. */
  readonly of: (panel: string) => PanelChannel<A>
}

export const makePanelChannels = <A>(options: { readonly empty: A; readonly same: (left: A, right: A) => boolean }): PanelChannels<A> => {
  const channels = new Map<string, PanelChannel<A>>()
  const make = (): PanelChannel<A> => {
    // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- a channel is made inside a plain view callback (`of`): SubscriptionRef has no unsafe constructor, and `make` only allocates
    const ref = Effect.runSync(SubscriptionRef.make(options.empty))
    return {
      current: () => ref.value,
      changes: SubscriptionRef.changes(ref),
      publish: next => {
        if (options.same(ref.value, next)) return
        // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- `publish` is the view's synchronous draw callback, the boundary where the set must run
        Effect.runSync(SubscriptionRef.set(ref, next))
      },
    }
  }
  return {
    of: panel => {
      const known = channels.get(panel)
      if (known !== undefined) return known
      const made = make()
      channels.set(panel, made)
      return made
    },
  }
}
