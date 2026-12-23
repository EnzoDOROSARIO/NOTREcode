// oxlint-disable-next-line no-restricted-imports -- V8's flag tag is what this child reports: no Effect service reads it.
import { cachedDataVersionTag } from 'node:v8'
import { capHeapGrowth } from '../../src/heap-growth.ts'

/** Prints V8's flag tag right after `capHeapGrowth` is called and once it fired: timers of one delay fire in the order they were set. */
if (process.argv[2] === 'cap') capHeapGrowth({ afterMs: 1 })
const before = cachedDataVersionTag()
// oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the timer under test is a real one; this only runs after it, whatever the clock does.
setTimeout(() => {
  console.log(JSON.stringify([before, cachedDataVersionTag()]))
}, 1)
