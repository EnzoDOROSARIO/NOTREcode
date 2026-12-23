// oxlint-disable-next-line no-restricted-imports -- V8's own flags, set in a running process: no Effect service reaches the engine's heap policy.
import { setFlagsFromString } from 'node:v8'

/**
 * How a long-lived process keeps its heap small: `--heap-growing-percent=50` lets the old generation grow 1.5 times its
 * live size before a major collection instead of 4 times, and `--memory-saver-mode` makes each one compact and give its
 * pages back (measured on `notre serve`, plans/03-harness.md Performance budgets).
 */
export const heapGrowthFlags = ['--heap-growing-percent=50', '--memory-saver-mode'] as const

/**
 * Turns those flags on once this process has run for `afterMs`. A command that ends sooner never pays for them: they
 * cost `notre threads list` and a server's boot about 15 % of their instructions and saved neither any peak memory
 * (plans/03-harness.md). Waiting on the clock instead of naming the long-lived commands means none can be forgotten.
 *
 * V8 keys compiled code by its flags, so a chunk first loaded after the switch compiles once more, and so does the next
 * short command that loads that same chunk. The timer never keeps the process alive. Bun has another engine and no such flags.
 */
export const capHeapGrowth = (options: { readonly afterMs: number }): void => {
  const versions = globalThis.process?.versions
  if (versions === undefined || 'bun' in versions) return
  setTimeout(() => {
    for (const flag of heapGrowthFlags) setFlagsFromString(flag)
  }, options.afterMs).unref()
}
