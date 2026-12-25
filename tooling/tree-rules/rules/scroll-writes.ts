import { treeRule } from '../rule.ts'

/** Who may write a scroll position itself: the timeline, which keeps the text in place, and the composer's own field. */
const writers: ReadonlySet<string> = new Set([
  'plugins/threads/src/ui/timeline-component.ts',
  'plugins/threads/src/ui/composer-editor.ts',
  'plugins/threads/src/ui/composer-scroll.ts',
])

const write = /\.scrollTop\s*[-+]?=(?!=)|\.scroll(?:To|By|IntoView)\(/u

/**
 * The timeline keeps the text being read where it last measured it. A scroll written past it is made up for twice, or
 * undone, when a page lands before the browser tells of it. `ScrollPlace` (`@notrecode/web-plugin/scroll-place`) tells at once.
 */
export const scrollWrites = treeRule({
  id: 'scroll-writes',
  reads: path => /^plugins\/(?:threads|agent-loop)\/src\/ui\/.*\.ts$/u.test(path) && !writers.has(path),
  scan: ({ path, text }): ReadonlyArray<string> | undefined => {
    const found = text.split('\n').flatMap((line, at) => (write.test(line) ? [`${path}:${String(at + 1)} ${line.trim()}`] : []))

    return found.length === 0 ? undefined : found
  },
})
