/** What a toast shows; the page keeps one at a time (`apps/web/src/web/ui/toast.ts`). */
export interface ToastInput {
  readonly message: string
}

type Listener = (input: ToastInput) => void

const listeners = new Set<Listener>()

/**
 * The page's inbox for toasts any code can raise: the thread list's archive toast and `api.toast` for plugin UI. The
 * thread list owns the one visible toast and its timer (its own model), so this stays a plain sink with no timer of
 * its own; a thread list that is not drawn yet gets no toast, and nothing is queued.
 */
export const toasts = {
  show: (input: ToastInput): void => {
    for (const listener of listeners) listener(input)
  },
  subscribe: (listener: Listener): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}
