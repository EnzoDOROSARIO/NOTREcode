import type { ChangeSet } from './contracts.ts'

/** The file a project writes its review rules in, at its root and in any folder (Claude Code's `/code-review`). */
const guidelineName = 'REVIEW.md'

/** At most this many characters of one REVIEW.md reach the reviewer: a rules file, not a manual. */
const maxGuidelineChars = 8_000

/**
 * The REVIEW.md paths that apply to a change, relative to the workspace: the root one, then one per folder above a
 * changed file (its old path too), shallow before deep so the closest rules come last and read as the most specific.
 */
const candidatesOf = (changes: ChangeSet): ReadonlyArray<string> => {
  const folders = new Set<string>([''])
  for (const file of changes.files)
    for (const changed of [file.path, file.oldPath ?? file.path]) {
      const parts = changed.split('/').slice(0, -1)
      for (let depth = 1; depth <= parts.length; depth++) folders.add(parts.slice(0, depth).join('/'))
    }
  return [...folders]
    .sort((left, right) => (left === '' ? 0 : left.split('/').length) - (right === '' ? 0 : right.split('/').length) || left.localeCompare(right))
    .map(folder => (folder === '' ? guidelineName : `${folder}/${guidelineName}`))
}

/** The reviewer prompt's section for the guidelines found, each under its path; empty when there are none. */
const render = (guidelines: ReadonlyArray<{ readonly path: string; readonly text: string }>): string =>
  guidelines.length === 0
    ? ''
    : [
        'Follow these review guidelines (REVIEW.md files, the root first and the closest folder last; a closer one wins):',
        ...guidelines.map(each => {
          const text = each.text.trim()
          return `\n--- ${each.path} ---\n${text.length > maxGuidelineChars ? `${text.slice(0, maxGuidelineChars)}\n[cut at ${maxGuidelineChars} characters]` : text}`
        }),
      ].join('\n')

export const ReviewGuidelines = { candidatesOf, render } as const
