/**
 * A command word a person mistyped (`notre seerve`) must be refused before any runtime boots: booting is what made the
 * typo wait ten seconds, open a REPL and start a thread called "seerve". Pure data and string distance only, so the
 * refusal is instant and testable without a kernel.
 */

const distance = (left: string, right: string): number => {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row += 1) {
    let diagonal = previous[0] ?? 0
    previous[0] = row
    for (let column = 1; column <= right.length; column += 1) {
      const above = previous[column] ?? 0
      const substitution = diagonal + (left[row - 1] === right[column - 1] ? 0 : 1)
      previous[column] = Math.min(above + 1, (previous[column - 1] ?? 0) + 1, substitution)
      diagonal = above
    }
  }
  return previous[right.length] ?? 0
}

/** The words directly under a path prefix: `threads` → `list`, `create`; `''` → every root command. */
const childrenOf = (paths: ReadonlyArray<ReadonlyArray<string>>, prefix: ReadonlyArray<string>): ReadonlyArray<string> => {
  const children = new Set<string>()
  for (const path of paths) {
    if (path.length <= prefix.length) continue
    if (!prefix.every((segment, index) => path[index] === segment)) continue
    const child = path[prefix.length]
    if (child !== undefined) children.add(child)
  }
  return [...children]
}

/**
 * What the word probably meant: a unique prefix first (`serv` → `serve`), then the words within edit distance 2 when
 * one is strictly closest. More than one equally close word means no single guess; the caller falls back to help.
 *
 * `certain` marks the guesses worth refusing on their own: a prefix somebody typed on purpose, or one edit away from a
 * real word. Two edits is a coincidence as often as a typo (`hello` → `help` is two), and a command a plugin adds may
 * be exactly that word, so the caller waits for the table that knows.
 */
const closestWord = (word: string, candidates: ReadonlyArray<string>): { readonly suggestion: string; readonly certain: boolean } | undefined => {
  const lower = word.toLowerCase()
  const prefixed = candidates.filter(candidate => candidate.toLowerCase().startsWith(lower))
  if (prefixed.length === 1) return { suggestion: prefixed[0] ?? '', certain: true }
  const ranked = candidates
    .map(candidate => ({ candidate, distance: distance(lower, candidate.toLowerCase()) }))
    .filter(entry => entry.distance <= 2)
    .sort((left, right) => left.distance - right.distance)
  const best = ranked[0]
  if (best === undefined) return undefined
  if (ranked.filter(entry => entry.distance === best.distance).length !== 1) return undefined
  return { suggestion: best.candidate, certain: best.distance <= 1 }
}

/**
 * Whether every typed word is a command word at its position. A word with no children below it starts the positionals
 * (`notre ops run threads.list`), so the rest of the line is that command's arguments, not more command words.
 */
export const isKnownCommand = (words: ReadonlyArray<string>, paths: ReadonlyArray<ReadonlyArray<string>>): boolean => {
  for (const [index, word] of words.entries()) {
    const children = childrenOf(paths, words.slice(0, index))
    if (children.length === 0) return true
    if (!children.includes(word)) return false
  }
  return true
}

export interface MistypedCommand {
  /** The word as typed, e.g. `seerve`. */
  readonly word: string
  /** The full command path to suggest, e.g. `serve` or `threads list`. */
  readonly suggestion: string
  /** Where the word sits in the typed words: `0` is the command name itself, `1` a subcommand, and so on. */
  readonly index: number
  /** A prefix or one edit away: a typo the caller can refuse without the installation's own command table. */
  readonly certain: boolean
}

/**
 * The word on the line that looks like a mistyped command path, if any. Each typed word is checked against the words
 * that are valid at that position, so `notre threds list` names `threds` and `notre threads lst` names `lst`.
 */
export const mistypedCommand = (options: {
  readonly words: ReadonlyArray<string>
  readonly paths: ReadonlyArray<ReadonlyArray<string>>
}): MistypedCommand | undefined => {
  for (const [index, word] of options.words.entries()) {
    if (/[\s"']/u.test(word)) return undefined
    // A two-letter word can be a generated alias (`ps` for processes) the table does not know; do not guess.
    if (word.length < 3) continue
    const prefix = options.words.slice(0, index)
    const children = childrenOf(options.paths, prefix)
    if (children.includes(word)) continue
    // A positional argument (`notre ops run threads.list`) is not a command word: nothing is valid below that path.
    if (children.length === 0) return undefined
    const guess = closestWord(word, children)
    if (guess === undefined) return undefined
    return { word, suggestion: [...prefix, guess.suggestion].join(' '), index, certain: guess.certain }
  }
  return undefined
}
