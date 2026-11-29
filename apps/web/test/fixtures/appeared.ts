import { Effect } from 'effect'

/**
 * Resolves once `element` holds a node matching `selector` (and showing `text`, when given): an island's Commands answer
 * on their own fiber, so a test waits on the DOM change itself rather than on a timer.
 */
export const appeared = (element: Element, selector: string, text?: string) =>
  Effect.callback<Element>(resume => {
    const find = () => [...element.querySelectorAll(selector)].find(node => text === undefined || node.textContent === text) ?? null
    const found = find()
    if (found !== null) return resume(Effect.succeed(found))
    const observer = new MutationObserver(() => {
      const match = find()
      if (match === null) return
      observer.disconnect()
      resume(Effect.succeed(match))
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })
