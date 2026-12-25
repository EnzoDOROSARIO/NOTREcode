import { treeRule } from '../rule.ts'

/** What one source says of the change streams kept answers follow, by operation constant. */
export interface FollowedWatches {
  /** Named as the `changes` of a followed read. */
  readonly followed: ReadonlyArray<string>
  /** Said to follow, with `following(…)`. */
  readonly said: ReadonlyArray<string>
  /** Read through the shared hub, which passes no such word on. */
  readonly shared: ReadonlyArray<string>
}

const names = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(match => match[1] ?? match[2] ?? '')

/**
 * An answer kept until its change stream speaks is dropped once more when the server says it hears the changes
 * (`following` of `@notrecode/kernel/following`). A stream that never says so loses the change made between the first read
 * and its own start, and the page shows the old answer until the next one.
 */
export const followedWatches = treeRule({
  id: 'followed-watches',
  reads: path => /^(?:apps|packages|plugins)\/[^/]+\/src\/.*\.ts$/u.test(path) && !path.endsWith('.gen.ts'),
  scan: ({ text }): FollowedWatches | undefined => {
    const found = {
      followed: text.includes('web-plugin/followed-reads') ? names(text, /\bchanges:\s*(?:(?:\w+\.)*(\w+)\.id\b|'([^']+)')/gu) : [],
      said: names(text, /\bfollowing\((\w+)\)/gu),
      shared: names(text, /\bconst (\w+) = defineOperation\(\{(?:(?!defineOperation)[^])*?\bfanout: true/gu),
    }

    return Object.values(found).every(each => each.length === 0) ? undefined : found
  },
})

/** The followed streams that would lose a change, with the file that follows each. */
export const silentWatches = (facts: ReadonlyMap<string, FollowedWatches>) => {
  const all = [...facts.values()]
  const said = new Set(all.flatMap(each => each.said))
  const shared = new Set(all.flatMap(each => each.shared))

  return [...facts].flatMap(([file, { followed }]) =>
    [...new Set(followed)].flatMap(watch => {
      if (shared.has(watch)) return [{ file, watch, why: 'is shared through the hub (`fanout`), so no page hears that it follows: take `fanout` off' }]
      return said.has(watch)
        ? []
        : [{ file, watch, why: 'never says that it follows: run `following(…)` from @notrecode/kernel/following once it hears every change' }]
    }),
  )
}
