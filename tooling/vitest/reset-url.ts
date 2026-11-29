import { afterEach } from '@effect/vitest'

/**
 * The address bar is page-global state: a view writes it (`url-state.ts`), and a test that drives that view leaves the
 * search it wrote behind. The next test in the same file then boots on it, and a view that reads its search at `init`
 * starts filtered by a query it never typed. Every test therefore starts on the bare page, in the files that have a
 * `location` at all (a `happy-dom` file does; a Node-only one does not, and is left alone).
 */
afterEach(() => {
  if (typeof globalThis.history === 'undefined' || typeof globalThis.location === 'undefined') return
  globalThis.history.replaceState(null, '', '/')
})
