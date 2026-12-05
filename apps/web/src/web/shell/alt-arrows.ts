/**
 * A control that answers Alt+↑/↓ itself (a queued message moves with them) or a multi-line field with text, whose caret
 * they move. The composer takes the focus on every thread switch, so an empty one leaves them to the page: Alt+↓ again
 * goes on to the next thread, as Slack's message field does (dogfood 2026-12-05 d-web #4).
 */
export const ownsAltArrows = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  if (target.closest('[aria-keyshortcuts*="Alt+ArrowUp"]') !== null) return true
  if (target instanceof HTMLTextAreaElement) return target.value !== ''
  return target.isContentEditable && (target.textContent ?? '') !== ''
}
