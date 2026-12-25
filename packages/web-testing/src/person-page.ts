/**
 * Run in a page before its own scripts: it stands for a person's. Playwright's browsers and happy-dom both say a program
 * drives them (`navigator.webdriver`), and the server takes nothing such a page shows as read; a test of that rule sets
 * the mark back in an init script.
 */
export const standsForAPerson = () => {
  Object.defineProperty(Object.getPrototypeOf(globalThis.navigator), 'webdriver', { configurable: true, get: () => false })
}
