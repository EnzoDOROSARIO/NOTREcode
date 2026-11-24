/**
 * Ported from `@dshfiles/prompt-stash` `src/prompt-search.ts` (MIT), which matched the composer's cmdk rows.
 *
 * The DSH client's default scorer was superlinear in the value length and a prompt body reaches 20 000 characters, so
 * a saved prompt matches on a case-insensitive ordered subsequence instead: the rows it keeps are the same ones the
 * default scorer kept, and every match scores alike so the list keeps its own order while the user types. Here the
 * matcher runs in `prompts.list`, so the CLI and agents get the same search the composer had.
 */
const separators = /[\s-]/g

export const matchesPromptSearch = (input: { readonly value: string; readonly search: string }): boolean => {
  const needle = input.search.replace(separators, ' ').trim().toLowerCase()
  if (needle.length === 0) return true

  const haystack = input.value.replace(separators, ' ').toLowerCase()
  let index = 0
  for (const character of needle) {
    index = haystack.indexOf(character, index)
    if (index < 0) return false
    index += 1
  }
  return true
}

/** The value a saved prompt is searched as: id, title and body, as the DSH client built it. */
export const searchablePromptValue = (prompt: { readonly id: string; readonly title: string; readonly text: string }): string =>
  `${prompt.id} ${prompt.title} ${prompt.text}`
