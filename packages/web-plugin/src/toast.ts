import type { Schema } from 'effect'

/** What a toast offers besides Dismiss: one action, as the page command the shell runs when it is pressed. */
interface ToastAction {
  /** The button's words (`Undo`). */
  readonly label: string
  /**
   * A page command (`page.thread.unarchive`), run as a palette row runs it: the shell learns nothing about the plugin
   * that raised the toast, and the action still works with the view that raised it gone.
   */
  readonly command: string
  readonly input: Readonly<Record<string, Schema.Json>>
}

/** What a toast shows: what happened, and the one action it offers. */
export interface ToastInput {
  readonly message: string
  /** `Undo` for an archived thread or a removed view; absent, the toast only dismisses. */
  readonly action?: ToastAction | undefined
}

type Listener = (input: ToastInput) => void

const listeners = new Set<Listener>()

/**
 * The page's inbox for notices any code can raise: a thread archived, a saved view removed, a link copied, `api.toast`
 * for plugin UI. The shell owns the one visible toast (`shell-view.ts`, `#toast`) and its timer, so this stays a plain
 * sink with no timer of its own: it is drawn wherever the page is, a phone with its drawer closed included, and nothing
 * is queued while nothing draws it.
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

/**
 * Ctrl or Cmd+Z, unshifted, from outside any text field (where it is the field's own undo): the page's toast Undo, and
 * every list that undoes what its toast offers to.
 */
export const isToastUndoKey = (event: KeyboardEvent): boolean => {
  if (event.key.toLowerCase() !== 'z' || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey)) return false
  const target = event.target
  if (!(target instanceof HTMLElement)) return true
  return !(target.isContentEditable || target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null)
}
