import { PageUrl } from './url-state.ts'

/**
 * The address bar's debounced writer: a search box types, and the query reaches the URL once the typing stops instead of
 * once per keystroke. This lives beside `url-state.ts` rather than inside it because only a view that draws a search box
 * imports it, and the page's entry chunk should not carry the timer wiring of a view the user may never open.
 */

/** A page timer's handle: whatever the runtime's `setTimeout` returned, opaque to its callers. */
export type TimerHandle = ReturnType<typeof globalThis.setTimeout>

/** The browser's timer functions as the debounce takes them (a test replaces them with a fake clock). */
export interface Timers<Handle = TimerHandle> {
  readonly set: (millis: number, run: () => void) => Handle
  readonly clear: (handle: Handle) => void
}

const browserTimers: Timers = {
  set: (millis, run) => globalThis.setTimeout(run, millis),
  clear: handle => globalThis.clearTimeout(handle),
}

/** A run deferred to the end of a quiet period: the next `schedule` replaces the pending one. */
export interface Debounced<A> {
  readonly schedule: (value: A) => void
  readonly cancel: () => void
}

/** How long a query waits for the typing to stop before the URL carries it. */
const searchDelayMillis = 300

export class UrlSearch {
  static readonly searchDelayMillis = searchDelayMillis

  /**
   * Runs `run` with the last value scheduled, once `millis` pass without another schedule.
   */
  static debounced = <A, Handle>(millis: number, run: (value: A) => void, timers: Timers<Handle>): Debounced<A> => {
    let pending: { readonly handle: Handle } | null = null
    const cancel = () => {
      if (pending === null) return
      timers.clear(pending.handle)
      pending = null
    }
    return {
      cancel,
      schedule: value => {
        cancel()
        pending = {
          handle: timers.set(millis, () => {
            pending = null
            run(value)
          }),
        }
      },
    }
  }

  /** The thread list's search writer: one debounced `q`, replaced in the current history entry. */
  static debouncedSearch = (timers: Timers<TimerHandle> = browserTimers): Debounced<string> =>
    UrlSearch.debounced(UrlSearch.searchDelayMillis, value => PageUrl.write({ q: value.trim() === '' ? null : value }, 'replace'), timers)
}
