/**
 * Which local bookmark names of a jj repository are left over from work that landed. The sweep of `delete-landed.ts`
 * knows only the branches origin has, so a piece whose branch is gone there kept its name in the shared repository for
 * good (1,771 names on 2026-12-25). These are the rules; the hook reads git and jj and does the removal. Whatever could
 * not be read, or is not certain, stays.
 */

export interface LocalName {
  readonly name: string
  readonly sha: string
}

/** One commit the base does not have. */
export interface OutsideCommit {
  readonly sha: string
  readonly parents: ReadonlyArray<string>
  readonly author: string
  readonly title: string
}

const rows = (text: string): ReadonlyArray<ReadonlyArray<string>> =>
  text
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.split('\t'))

/** The rules for local names, and the readers of what they judge. */
export class LocalNameRules {
  /** The `jj bookmark list --all-remotes` template `parseNames` reads. A name jj would print in quotes keeps its quotes. */
  static readonly namesTemplate =
    'name ++ "\\t" ++ if(remote, remote, "") ++ "\\t" ++ if(!present, "absent", if(conflict, "conflict", normal_target.commit_id())) ++ "\\n"'

  /** The names with one commit and no branch on a remote. A quoted one is left out: it is not the text to remove by. */
  static readonly parseNames = (text: string): ReadonlyArray<LocalName> => {
    const read = rows(text)
    const elsewhere = new Set(read.flatMap(([name = '', remote = '', at]) => (remote !== '' && remote !== 'git' && at !== 'absent' ? [name] : [])))

    return read.flatMap(([name = '', remote, sha = '']) =>
      remote === '' && /^[0-9a-f]{40,}$/u.test(sha) && !/["'\\\s]/u.test(name) && !elsewhere.has(name) ? [{ name, sha }] : [],
    )
  }

  /** The `git log` format `parseCommits` reads. */
  static readonly commitFormat = '%H%x09%P%x09%ae%x09%s'

  static readonly parseCommits = (text: string): ReadonlyArray<OutsideCommit> =>
    rows(text).map(([sha = '', parents = '', author = '', ...title]) => ({
      sha,
      parents: parents.split(' ').filter(parent => parent !== ''),
      author,
      title: title.join('\t'),
    }))

  /** The commits by title, from lines of `<commit>\t<title>`. */
  static readonly parseTitles = (text: string): ReadonlyMap<string, ReadonlyArray<string>> => {
    const titles = new Map<string, Array<string>>()
    for (const [sha = '', ...title] of rows(text)) {
      const key = title.join('\t')
      const known = titles.get(key)
      if (known === undefined) titles.set(key, [sha])
      else known.push(sha)
    }

    return titles
  }

  /** Prints the files each commit given changes, without their content: what one patch and its equal always share. */
  static readonly filesScript = `set -o pipefail; printf '%s\\n' "$@" |
  git log --no-walk=unsorted --stdin --name-status --no-renames --remerge-diff --format='commit %H'`

  static readonly parseFiles = (text: string): ReadonlyMap<string, string> =>
    new Map(
      `\n${text}`
        .split('\ncommit ')
        .slice(1)
        .map(block => [block.slice(0, block.search(/\n|$/u)), block.slice(block.search(/\n|$/u)).trim()] as const),
    )

  /** Whether each commit that changes files has a namesake on the base that changes the same ones: no patch can be equal without. */
  static readonly sameFiles = (input: {
    readonly commits: ReadonlyArray<OutsideCommit>
    readonly titles: ReadonlyMap<string, ReadonlyArray<string>>
    readonly files: ReadonlyMap<string, string>
  }): boolean =>
    input.commits.every(({ sha, title }) => {
      const files = input.files.get(sha)

      return files === '' || (files !== undefined && title !== '' && (input.titles.get(title) ?? []).some(namesake => input.files.get(namesake) === files))
    })

  /**
   * Prints `<patch id> <commit>` for each commit given that changes something. A merge prints only what its author changed
   * beyond the merge git makes itself. `--full-index` because a picture's patch is told apart by its object ids alone.
   */
  static readonly patchesScript = `set -o pipefail; printf '%s\\n' "$@" |
  git log --no-walk=unsorted --stdin -p --full-index --no-renames --no-ext-diff --no-textconv --remerge-diff --format='commit %H' |
  git patch-id --stable`

  static readonly parsePatches = (text: string): ReadonlyMap<string, string> =>
    new Map(
      text.split('\n').flatMap(line => {
        const [patch = '', sha = ''] = line.split(' ')

        return sha === '' ? [] : [[sha, patch] as const]
      }),
    )

  /** The commits each name has and the base lacks. */
  static readonly outsideOf = (names: ReadonlyArray<LocalName>, commits: ReadonlyArray<OutsideCommit>): ReadonlyMap<string, ReadonlyArray<OutsideCommit>> => {
    const bySha = new Map(commits.map(commit => [commit.sha, commit]))

    return new Map(
      names.map(({ name, sha }) => {
        const found = new Map<string, OutsideCommit>()
        const below = [sha]
        for (let next = below.pop(); next !== undefined; next = below.pop()) {
          const commit = bySha.get(next)
          if (commit === undefined || found.has(next)) continue
          found.set(next, commit)
          below.push(...commit.parents)
        }

        return [name, [...found.values()]]
      }),
    )
  }

  /** Whether each titled commit has a namesake on the base: without one the work is not there, whatever its patch. */
  static readonly titled = (commits: ReadonlyArray<OutsideCommit>, titles: ReadonlyMap<string, ReadonlyArray<string>>): boolean =>
    commits.every(({ title }) => title === '' || titles.has(title))

  /** The commits whose content decides something: those of a name `titled` lets through, and their namesakes there. */
  static readonly wanted = (
    outside: ReadonlyMap<string, ReadonlyArray<OutsideCommit>>,
    titles: ReadonlyMap<string, ReadonlyArray<string>>,
  ): ReadonlyArray<string> => {
    const wanted = new Set<string>()
    for (const commits of outside.values()) {
      if (!LocalNameRules.titled(commits, titles)) continue
      for (const { sha, title } of commits) for (const each of [sha, ...(title === '' ? [] : (titles.get(title) ?? []))]) wanted.add(each)
    }

    return [...wanted]
  }

  /**
   * Whether the base holds this work: each commit has a namesake there with the same patch, or changes nothing. The title
   * alone is not enough (265 names had one on main over another content), and neither is a patch without its title.
   */
  static readonly landed = (input: {
    readonly commits: ReadonlyArray<OutsideCommit>
    readonly titles: ReadonlyMap<string, ReadonlyArray<string>>
    readonly patches: ReadonlyMap<string, string>
  }): boolean =>
    input.commits.every(({ sha, title }) => {
      if (title !== '' && !input.titles.has(title)) return false
      const patch = input.patches.get(sha)

      return patch === undefined || (title !== '' && (input.titles.get(title) ?? []).some(namesake => input.patches.get(namesake) === patch))
    })

  /** Whether a name holds what may be a thread's id: 4 or more hex characters with a digit, as in `l-1278-base`. */
  static readonly namesThread = (name: string): boolean => name.split(/[^0-9a-z]+/iu).some(part => /^(?=.*\d)[0-9a-f]{4,}$/iu.test(part))

  /** Whether one of these texts holds the name as a word of its own. */
  static readonly namedIn = (name: string, text: string): boolean => {
    const inWord = /[\w./-]/u
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
      const after = text.slice(at + name.length)
      // A full stop or a slash that ends the name is punctuation, unless more of a longer name follows it.
      if (!inWord.test(text.charAt(at - 1)) && !/^[./]*[\w-]/u.test(after)) return true
    }

    return false
  }
}
