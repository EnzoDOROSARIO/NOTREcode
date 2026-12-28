/**
 * The pure pull request rules, one place for every way into the landing queue and the check before each push:
 * a revision made from a pull request carries one line on its own, and a commit whose author is not one of the queue's
 * own is refused unless its text says which pull request it comes from (or a marked head reaches it, as a merge taken
 * whole). A text that names a pull request without a mark, a mark that cannot be read, two marks of one line that give
 * one number different heads, and a host with no own address are refused too.
 */

export interface PullRequestCommit {
  readonly commit: string
  readonly parents: ReadonlyArray<string>
  readonly authorName: string
  readonly authorEmail: string
  readonly text: string
}

type PullRequestMark =
  | { readonly kind: 'at'; readonly number: number; readonly head: string }
  | { readonly kind: 'not-taken'; readonly number: number; readonly why: string }

interface PullRequestLocatedMark {
  readonly commit: string
  readonly mark: PullRequestMark
}

/** A refusal from the pull request rules: its text and next step, with what lets the lane find the line that carries it. */
export interface PullRequestRefusal {
  readonly message: string
  readonly hint: string
  /** Numbers whose `Pull-Request: #n at <head>` line was read and refused. */
  readonly atNumbers: ReadonlyArray<number>
  /** PR numbers named with no mark, or in a mark that could not be read or conflicted. */
  readonly numbers: ReadonlyArray<number>
  /** The commit whose own text or author caused the refusal, when one names it. */
  readonly commit?: string | undefined
  /** The base could not be fetched, so nothing was read and nothing lands. */
  readonly fetchFailed?: boolean | undefined
}

export interface PullRequestReading {
  readonly marks: ReadonlyArray<PullRequestLocatedMark>
  readonly refusals: ReadonlyArray<PullRequestRefusal>
  readonly atMarks: ReadonlyArray<{ readonly number: number; readonly head: string }>
}

export interface PullRequestReadInput {
  readonly commits: ReadonlyArray<PullRequestCommit>
  /** E-mail addresses of the queue's own, lowercased and trimmed already. Empty when none is known. */
  readonly own: ReadonlyArray<string>
  /** The setting a refusal names, `integration-queue.ownAuthors` by default. */
  readonly setting?: string | undefined
}

const defaultSetting = 'integration-queue.ownAuthors'
const short = (commit: string) => (/^[0-9a-f]{12,64}$/iu.test(commit) ? commit.slice(0, 12) : commit)

const markLine = /^\s*Pull-Request:\s*(.*?)\s*$/iu
const atMark = /^#([1-9]\d*)\s+at\s+([0-9a-fA-F]{40})$/u
const notTakenMark = /^#([1-9]\d*)\s+not\s+taken:\s*(.*\S.*)$/u

const mentionPattern = /\b(?:pull\s+requests?|prs?)\s*#?\s*([1-9]\d*)\b/giu
const linkPattern = /\bgithub\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/([1-9]\d*)\b/giu

const mentionsOf = (text: string): ReadonlyArray<number> => {
  const numbers = new Set<number>()
  for (const pattern of [mentionPattern, linkPattern]) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      const number = Number(match[1])
      if (Number.isInteger(number) && number > 0) numbers.add(number)
    }
  }
  return [...numbers]
}

export class PullRequestMarks {
  static readonly form = 'Pull-Request: #<number> at <40 hex>'

  static readonly short = short

  /** The PR numbers a text names, with no mark read: `pull request 12`, `PR #12`, a GitHub `/pull/12` link. */
  static mentions(text: string): ReadonlyArray<number> {
    return mentionsOf(text)
  }

  /** Reads every commit's marks, mentions and author against the queue's own addresses. */
  static read(input: PullRequestReadInput): PullRequestReading {
    const setting = input.setting ?? defaultSetting
    const own = new Set(input.own.map(email => email.trim().toLowerCase()).filter(email => email !== ''))
    const refusals: Array<PullRequestRefusal> = []
    const marks: Array<PullRequestLocatedMark> = []

    for (const commit of input.commits) {
      for (const raw of commit.text.split('\n')) {
        const line = raw.replace(/\r$/u, '')
        const matched = markLine.exec(line)
        if (matched === null) continue
        const content = (matched[1] ?? '').trim()
        const at = atMark.exec(content)
        if (at !== null) {
          marks.push({ commit: commit.commit, mark: { kind: 'at', number: Number(at[1]), head: (at[2] ?? '').toLowerCase() } })
          continue
        }
        const notTaken = notTakenMark.exec(content)
        if (notTaken !== null) {
          marks.push({ commit: commit.commit, mark: { kind: 'not-taken', number: Number(notTaken[1]), why: (notTaken[2] ?? '').trim() } })
          continue
        }
        refusals.push({
          message: `The line \`${line.trim()}\` in ${short(commit.commit)} cannot be read.`,
          hint: `Write \`Pull-Request: #<number> at <40 hex>\`, or \`Pull-Request: #<number> not taken: <why>\` when the line holds nothing of it.`,
          atNumbers: [],
          numbers: [],
          commit: commit.commit,
        })
      }
    }

    if (refusals.length > 0) return { marks, refusals, atMarks: [] }

    if (input.commits.length > 0 && own.size === 0)
      return {
        marks,
        refusals: [
          {
            message: `This host has no address to tell the queue's own commits from others, so nothing lands.`,
            hint: `Run \`git config --global user.email <address>\` here, or fill ${setting}, then enqueue again.`,
            atNumbers: [],
            numbers: [],
          },
        ],
        atMarks: [],
      }

    const headsByNumber = new Map<number, Array<string>>()
    for (const located of marks) {
      if (located.mark.kind !== 'at') continue
      const heads = headsByNumber.get(located.mark.number) ?? []
      if (!heads.includes(located.mark.head)) heads.push(located.mark.head)
      headsByNumber.set(located.mark.number, heads)
    }
    for (const [number, heads] of headsByNumber) {
      if (heads.length <= 1) continue
      const [first = '', second = ''] = heads.toSorted()
      refusals.push({
        message: `The text of the line gives pull request #${String(number)} two different heads: ${short(first)} and ${short(second)}.`,
        hint: `Keep one head: write \`Pull-Request: #${String(number)} at <head>\` in the revision, then enqueue again.`,
        atNumbers: [number],
        numbers: [number],
      })
    }
    if (refusals.length > 0) return { marks, refusals, atMarks: [] }

    const markedNumbers = new Set(marks.map(located => located.mark.number))
    for (const commit of input.commits) {
      for (const number of mentionsOf(commit.text)) {
        if (markedNumbers.has(number)) continue
        refusals.push({
          message: `The text of ${short(commit.commit)} names pull request #${String(number)} but not the commit it was made from.`,
          hint: `Add the line \`Pull-Request: #${String(number)} at <head commit>\`, or \`Pull-Request: #${String(number)} not taken: <why>\` when the line holds nothing of it.`,
          atNumbers: [],
          numbers: [number],
          commit: commit.commit,
        })
      }
    }
    if (refusals.length > 0) return { marks, refusals, atMarks: [] }

    const markedHeads = new Set(marks.flatMap(located => (located.mark.kind === 'at' ? [located.mark.head] : [])))
    const parentOf = new Map(input.commits.map(commit => [commit.commit, commit.parents]))
    const reachable = (from: string): Set<string> => {
      const seen = new Set<string>()
      const queue = [from]
      while (queue.length > 0) {
        const at = queue.pop() ?? ''
        if (at === '' || seen.has(at)) continue
        seen.add(at)
        for (const parent of parentOf.get(at) ?? []) queue.push(parent)
      }
      return seen
    }
    const reachableFromMarked = new Set<string>()
    for (const head of markedHeads) for (const commit of reachable(head)) reachableFromMarked.add(commit)
    const ownAt = new Set(
      input.commits.flatMap(commit => (marks.some(located => located.commit === commit.commit && located.mark.kind === 'at') ? [commit.commit] : [])),
    )

    for (const commit of input.commits) {
      if (own.has(commit.authorEmail.trim().toLowerCase())) continue
      if (ownAt.has(commit.commit)) continue
      if (reachableFromMarked.has(commit.commit)) continue
      const name = commit.authorName.trim() === '' ? 'an unknown author' : commit.authorName.trim()
      refusals.push({
        message: `Commit ${short(commit.commit)} was written by ${name}, and its text does not say which pull request it comes from.`,
        hint: `Add the line \`Pull-Request: #<number> at <head commit>\` to its text, then enqueue again. If ${name} lands here too, add their address to ${setting}.`,
        atNumbers: [],
        numbers: [],
        commit: commit.commit,
      })
    }
    if (refusals.length > 0) return { marks, refusals, atMarks: [] }

    const byNumber = new Map<number, string>()
    for (const located of marks) if (located.mark.kind === 'at') byNumber.set(located.mark.number, located.mark.head)
    const atMarks = [...byNumber].map(([number, head]) => ({ number, head }))

    return { marks, refusals: [], atMarks }
  }
}
