import { Effect, FileSystem, Path } from 'effect'

/** One `.gitignore` line, with the repository-relative directory holding the file (`''` for the root). */
export interface IgnoreRule {
  readonly base: string
  readonly pattern: string
}

const globSegment = (glob: string) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')}$`,
    'u',
  )

/** Git's matching for the subset this repository uses: `name/` (directories only), `*.ext`, anchored `a/b/`. Negations (`!`) are not supported and skipped. */
export const isIgnored = (input: { readonly rules: ReadonlyArray<IgnoreRule>; readonly path: string; readonly directory: boolean }): boolean =>
  input.rules.some(rule => {
    if (rule.base !== '' && !input.path.startsWith(`${rule.base}/`)) return false
    const segments = (rule.base === '' ? input.path : input.path.slice(rule.base.length + 1)).split('/')
    const directoryOnly = rule.pattern.endsWith('/')
    const pattern = rule.pattern.replace(/^\//, '').replace(/\/$/, '')
    // A directory-only pattern matches an ancestor, or the target itself when it is a directory.
    const last = directoryOnly && !input.directory ? segments.length - 1 : segments.length
    if (pattern.includes('/')) {
      const anchored = globSegment(pattern)
      return segments.slice(0, last).some((_, index) => anchored.test(segments.slice(0, index + 1).join('/')))
    }
    const name = globSegment(pattern)
    return segments.slice(0, last).some(segment => name.test(segment))
  })

/** Parses one `.gitignore`: blank lines, comments and negations dropped. */
const parseGitignore = (input: { readonly base: string; readonly text: string }): ReadonlyArray<IgnoreRule> =>
  input.text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#') && !line.startsWith('!'))
    .map(pattern => ({ base: input.base, pattern }))

/** A checker reading the `.gitignore` of each ancestor directory of a path once (cached), relative to `root`. */
export const makeIgnoreCheck = Effect.fn('gitignore make check')(function* (input: { readonly root: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const cached = new Map<string, ReadonlyArray<IgnoreRule>>()
  const rulesIn = (base: string) =>
    Effect.gen(function* () {
      const known = cached.get(base)
      if (known !== undefined) return known
      const text = yield* fs.readFileString(path.join(input.root, base, '.gitignore')).pipe(Effect.orElseSucceed(() => ''))

      const rules = parseGitignore({ base, text })
      cached.set(base, rules)
      return rules
    })
  return (target: { readonly path: string; readonly directory: boolean }) =>
    Effect.gen(function* () {
      const segments = target.path.split('/')
      const ancestors = ['']
      for (let index = 1; index < segments.length; index++) ancestors.push(segments.slice(0, index).join('/'))
      const rules = (yield* Effect.forEach(ancestors, rulesIn, { concurrency: 1 })).flat()

      return isIgnored({ rules, path: target.path, directory: target.directory })
    })
})
