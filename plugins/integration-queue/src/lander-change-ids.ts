/**
 * jj's `change-id` commit header across a lander rebase (one-landing-path P16): `git rebase` writes commits without it,
 * so each rewritten commit gets back its original's id, matched by author, date and message, which a rebase keeps.
 */

const headerOf = (commit: string) => {
  const end = commit.indexOf('\n\n')

  return end === -1 ? { header: commit, body: '' } : { header: commit.slice(0, end + 1), body: commit.slice(end + 1) }
}

const changeIdPrefix = 'change-id '

export const LanderChangeIds = {
  of: (commit: string) =>
    headerOf(commit)
      .header.split('\n')
      .find(line => line.startsWith(changeIdPrefix))
      ?.slice(changeIdPrefix.length),
  rewrite: (input: { readonly commit: string; readonly parent: string; readonly id: string | undefined }) => {
    const parts = headerOf(input.commit)
    const header = parts.header
      .slice(0, -1)
      .split('\n')
      .flatMap(line => {
        if (line.startsWith('parent ')) return [`parent ${input.parent}`]
        if (line.startsWith(changeIdPrefix) && input.id !== undefined) return []
        if (line.startsWith('committer ') && input.id !== undefined) return [line, `${changeIdPrefix}${input.id}`]

        return [line]
      })

    return `${header.join('\n')}\n${parts.body}`
  },
}
