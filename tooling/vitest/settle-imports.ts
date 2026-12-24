import { afterAll, vi } from 'vitest'

/**
 * A test may end while an `import()` it started is still loading: a page chunk, a panel's body. Vitest then waits once for
 * the loads already asked for, and rejects those asked for since with `EnvironmentTeardownError`. The module that needed
 * one stays failed in the graph the worker keeps (`isolate: false`), so the next file that imports it is red for a leak it
 * did not make. A file therefore ends once every import it started has settled. The wait is on those imports, never on a
 * time, and it swallows nothing: an import that throws still reaches whoever awaits it, or Vitest as an unhandled error.
 *
 * `vitest.config.ts` lists this file last. After-hooks run last registered first, so the recorders before it in the list
 * write their traces with these imports in them. 30 s is a ceiling for an import that never settles, which fails the file
 * that started it; the 2 s of an ordinary hook is too short for a first load of the CLI on a busy host.
 */
afterAll(() => vi.dynamicImportSettled(), 30_000)
