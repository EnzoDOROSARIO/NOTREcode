/** What a revision decided for the changelog: its user-facing sentences, an explicit none, or nothing at all. */
type ChangelogDecision = { readonly _tag: 'Lines'; readonly lines: ReadonlyArray<string> } | { readonly _tag: 'None' } | { readonly _tag: 'Missing' }

const changelogLine = /^Changelog:\s*(.*?)\s*$/u

/** Another trailer (`Work-Done: …`, `Changelog: …`): the sentence above it ends there. */
const trailerLine = /^[A-Z][A-Za-z]*(?:-[A-Za-z]+)*: /u

/** A sentence wrapped over several lines goes on until a blank line or the next trailer. */
const changelogOf = (description: string): ChangelogDecision => {
  const sentences: Array<string> = []
  let open = false
  for (const raw of description.split(/\r?\n/u)) {
    const line = raw.trim()
    const decided = changelogLine.exec(line)?.[1]
    if (decided !== undefined) sentences.push(decided)
    else if (open && line !== '' && !trailerLine.test(line)) sentences.push(`${sentences.pop() ?? ''} ${line}`.trim())
    open = decided !== undefined || (open && line !== '' && !trailerLine.test(line))
  }
  const lines = new Set(sentences.filter(sentence => sentence !== '' && sentence.toLowerCase() !== 'none'))
  if (lines.size > 0) return { _tag: 'Lines', lines: [...lines] }
  return sentences.some(sentence => sentence.toLowerCase() === 'none') ? { _tag: 'None' } : { _tag: 'Missing' }
}

const acronyms = new Set(['ai', 'api', 'cli', 'mcp', 'sdk', 'tui', 'ui', 'vcs'])

/** An id as a person reads it: `ai-accounts` is `AI accounts`. */
const areaName = (id: string): string =>
  id
    .split(/[-_\s]+/u)
    .filter(word => word !== '')
    .map((word, index) => (acronyms.has(word) ? word.toUpperCase() : index === 0 ? word.replace(/^\p{Ll}/u, first => first.toUpperCase()) : word))
    .join(' ')

/** The part of the product a revision's title names (`fix(agent-loop, web): …` is `Agent loop`), or undefined without one. */
const changelogArea = (title: string): string | undefined => {
  const scope = /^[a-z]+\(([^),]+)[^)]*\)!?:\s/u.exec(title)?.[1]?.trim()
  return scope === undefined || scope === '' ? undefined : areaName(scope)
}

/** Command names keep their lower case at the start of a sentence. */
const lowerCaseName = /^(?:jj|git|gh|notre|npm|pnpm|node)\b/u

/** One line as a sentence of a list: a capital first and a full stop last, whatever its author wrote. */
const sentence = (text: string): string => {
  const line = lowerCaseName.test(text) ? text : text.replace(/^\p{Ll}/u, first => first.toUpperCase())
  return /[\p{L}\p{N}`)”"%]$/u.test(line) ? `${line}.` : line
}

/** A revision's `Changelog:` lines and the part of the product they belong to. */
export class Changelog {
  static readonly of = changelogOf
  static readonly area = changelogArea
  static readonly areaName = areaName
  static readonly sentence = sentence
}
