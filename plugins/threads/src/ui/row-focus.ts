/**
 * Keeps the focus on a row's own control (its title, its `⋯`) while the row moves. A row that changes section is drawn
 * again in its new place, which removes the control that held the focus and leaves the page with none: a thread pinned
 * from its menu before its facts arrived gave the focus back to its `⋯`, then lost it as the facts moved the row.
 *
 * It follows the row only when the move itself took the focus. A focus that went elsewhere first (a rename field, a
 * dialog, another panel, a press on the page) stays there, and a row that left the list takes nothing with it.
 */
export const keepRowFocus = (list: Element): void => {
  const document = list.ownerDocument
  let held: Element | null = null
  list.addEventListener('focusin', event => {
    const target = event.target instanceof Element ? event.target : null
    held = target !== null && target.id !== '' && target.closest('[data-thread]') !== null ? target : null
  })
  // A removed control can report a blur too: once the render is over, only one still on the page was left on purpose.
  list.addEventListener('focusout', () =>
    queueMicrotask(() => {
      if (held?.isConnected === true && document.activeElement !== held) held = null
    }),
  )
  new MutationObserver(() => {
    if (held === null || held.isConnected) return
    const { id } = held
    held = null
    if (document.activeElement !== null && document.activeElement !== document.body) return
    const moved = document.getElementById(id)
    if (moved !== null && list.contains(moved)) moved.focus({ preventScroll: true })
  }).observe(list, { childList: true, subtree: true })
}
