/* oxlint-disable antislop/no-export-bag -- this module is the one alias-claim rule: the claims an exposure makes, how they resolve, and the clash vocabulary, read together by the CLI plan and `notre doctor`. */

/**
 * The one-letter aliases an exposure declares (`CliNaming.aliases` strings), and how they are resolved.
 *
 * A plugin says which letters its own commands should answer to, as data on the exposure where it declares the command.
 * One table is built from every declaration, so the letters are resolved like kernel slots instead of by whoever loaded
 * first: a built-in command always keeps its letter (a plugin can never take `s` from `notre status`), and two plugins
 * claiming one letter both lose it, with the clash named in `notre --help` and `notre doctor` plus the setting that settles
 * it (`cli.aliases`, mapping the letter to an operation). Never the load order.
 */

/** The letters an exposure asks for, from its `cli.aliases`: strings are letters, arrays are alternative paths. */
export const declaredAliasLetters = (cli: { readonly aliases?: ReadonlyArray<string | ReadonlyArray<string>> } | undefined): ReadonlyArray<string> =>
  (cli?.aliases ?? []).flatMap(entry => (typeof entry === 'string' ? [entry] : []))

/** Whether `alias` is a one-letter shortcut rather than another spelling of the command path. */
export const isAliasLetter = (alias: string) => /^[a-z]$/u.test(alias)

/**
 * The word a claimed letter abbreviates: the group's own word when the command is its group's `default` (`notre i` is
 * `notre inbox`, which already runs `inbox.list`), else the command's own word where it sits (`notre notes archive` → `a`
 * under `notes`).
 */
export const aliasWordPath = (options: { readonly path: ReadonlyArray<string>; readonly default: boolean }): ReadonlyArray<string> =>
  options.default && options.path.length > 1 ? options.path.slice(0, -1) : options.path

/** One claimed letter: the word it would abbreviate, and the operation and plugin that stand behind it. */
export interface AliasClaim {
  /** The word path the letter abbreviates (`inbox` for a group default, `notes archive` for a verb). */
  readonly at: ReadonlyArray<string>
  readonly letter: string
  readonly operation: string
  /** The plugin that serves the operation, or `null` for a built-in command. */
  readonly plugin: string | null
}

/** A letter two plugins claim with no built-in answer for it: neither gets it until someone decides. */
export interface AliasClash {
  /** The word path the letter would abbreviate, as `at` joined. */
  readonly at: string
  readonly letter: string
  /** The claims, in declaration order, each with the operation it abbreviates. */
  readonly claims: ReadonlyArray<{ readonly operation: string; readonly plugin: string | null }>
}

/** The level a claimed letter answers at: the parent of the word it abbreviates (`notes archive` → `notes`). */
export const aliasLevelOf = (at: ReadonlyArray<string>) => at.slice(0, -1).join(' ')

/**
 * The letters of `claims` that stay, those that were dropped and why, and the clashes nobody resolved yet. A claim is a
 * built-in one when it names no plugin; a built-in claim always keeps its letter, and a letter only one plugin claims is
 * its own. Two plugins claiming one letter at one level is unresolved: neither gets it, and the clash is reported.
 */
/** A claim that lost its letter, with the reason in the words of the fix. */
interface DroppedAliasClaim extends AliasClaim {
  readonly reason: string
}

/** What one set of claims resolves to: the letters that stay, those dropped and why, and the clashes nobody settled. */
interface ResolvedAliasClaims {
  readonly kept: ReadonlyArray<AliasClaim>
  readonly dropped: ReadonlyArray<DroppedAliasClaim>
  readonly clashes: ReadonlyArray<AliasClash>
}

export const resolveAliasClaims = (claims: ReadonlyArray<AliasClaim>): ResolvedAliasClaims => {
  const kept: Array<AliasClaim> = []
  const dropped: Array<DroppedAliasClaim> = []
  const clashes: Array<AliasClash> = []
  const groups = new Map<string, Array<AliasClaim>>()
  for (const claim of claims) {
    const key = `${aliasLevelOf(claim.at)} ${claim.letter}`
    groups.set(key, [...(groups.get(key) ?? []), claim])
  }
  for (const group of groups.values()) {
    const builtIn = group.find(claim => claim.plugin === null)
    if (builtIn !== undefined) {
      // A built-in command keeps its letter: a plugin alias can never shadow `notre status`, `notre threads` or a verb.
      kept.push(builtIn)
      for (const claim of group.filter(each => each !== builtIn)) dropped.push({ ...claim, reason: `a built-in command answers to "${claim.letter}" there` })
      continue
    }
    if (group.length === 1) {
      const [only] = group
      if (only !== undefined) kept.push(only)
      continue
    }
    const [first] = group
    if (first === undefined) continue
    clashes.push({ at: first.at.join(' '), letter: first.letter, claims: group.map(claim => ({ operation: claim.operation, plugin: claim.plugin })) })
    for (const claim of group) dropped.push({ ...claim, reason: `two plugins claim "${claim.letter}": neither gets it until one is chosen` })
  }
  return { kept, dropped, clashes }
}
