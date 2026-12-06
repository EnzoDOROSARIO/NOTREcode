/**
 * The Files panel's text work, kept pure so a test reads it without a page: where a search matches in the open file, how
 * one line's highlighted tokens split around those matches, and which lines a change against the base added or removed.
 */

/** One line of a hunk, as `reviews.threadDiff` reports it: its kind and its number on each side. */
interface HunkLine {
  readonly kind: 'context' | 'add' | 'delete'
  readonly text: string
  readonly oldLine: number | null
  readonly newLine: number | null
}

/** A deleted line drawn back in the file: its text and its number in the base. */
export interface DeletedLine {
  readonly text: string
  readonly oldLine: number
}

/** What a file's change against its base did to the file as it is now (Zed's and VS Code's gutter). */
interface LineChanges {
  /** The current file's lines the change added. */
  readonly added: ReadonlySet<number>
  /** The base's lines the change removed, by the current line they sat above (the line after the last one for the end). */
  readonly deletedBefore: ReadonlyMap<number, ReadonlyArray<DeletedLine>>
}

/**
 * Where each hunk's added and deleted lines fall in the file as it is now: an added line by its new number, a deleted run
 * above the next line the hunk keeps or adds (or the line after the hunk when it ends with the deletion).
 */
const lineChanges = (hunks: ReadonlyArray<{ readonly newStart: number; readonly newLines: number; readonly lines: ReadonlyArray<HunkLine> }>): LineChanges => {
  const added = new Set<number>()
  const deletedBefore = new Map<number, Array<DeletedLine>>()
  for (const hunk of hunks) {
    let pending: Array<DeletedLine> = []
    let next = hunk.newStart
    const flush = (anchor: number) => {
      if (pending.length === 0) return
      deletedBefore.set(anchor, [...(deletedBefore.get(anchor) ?? []), ...pending])
      pending = []
    }
    for (const line of hunk.lines) {
      if (line.kind === 'delete') {
        if (line.oldLine !== null) pending.push({ text: line.text, oldLine: line.oldLine })
        continue
      }
      const at = line.newLine ?? next
      flush(at)
      if (line.kind === 'add') added.add(at)
      next = at + 1
    }
    flush(Math.max(next, hunk.newStart + hunk.newLines))
  }
  return { added, deletedBefore }
}

/**
 * One change as VS Code's quick diff counts them: a run of added and removed lines with no kept line between them (a
 * git hunk's context can hold several). `marked` are the current lines its gutter mark covers (its added lines, or the
 * line its removed lines sat above), `after` the line its peek opens under.
 */
export interface ChangeBlock {
  readonly kind: 'added' | 'modified' | 'deleted'
  readonly marked: ReadonlyArray<number>
  readonly after: number
  readonly deleted: ReadonlyArray<DeletedLine>
  readonly added: ReadonlyArray<{ readonly text: string; readonly newLine: number }>
}

const changeBlocks = (hunks: ReadonlyArray<{ readonly newStart: number; readonly newLines: number; readonly lines: ReadonlyArray<HunkLine> }>) => {
  const blocks: Array<ChangeBlock> = []
  for (const hunk of hunks) {
    let deleted: Array<DeletedLine> = []
    let added: Array<{ readonly text: string; readonly newLine: number }> = []
    let next = hunk.newStart
    const close = (anchor: number) => {
      if (deleted.length === 0 && added.length === 0) return
      const marked = added.length > 0 ? added.map(line => line.newLine) : [anchor]
      const kind = added.length === 0 ? 'deleted' : deleted.length === 0 ? 'added' : 'modified'
      blocks.push({ kind, marked, after: marked.at(-1) ?? anchor, deleted, added })
      deleted = []
      added = []
    }
    for (const line of hunk.lines) {
      if (line.kind === 'delete') {
        if (line.oldLine !== null) deleted.push({ text: line.text, oldLine: line.oldLine })
        continue
      }
      const at = line.newLine ?? next
      next = at + 1
      if (line.kind === 'add') added.push({ text: line.text, newLine: at })
      else close(at)
    }
    close(Math.max(next, hunk.newStart + hunk.newLines))
  }
  return blocks
}

/** One match of the find box: its line (1-based) and its character range on that line. */
export interface Match {
  readonly line: number
  readonly start: number
  readonly end: number
}

/** Matches a find counts at most, so a one-letter query in a huge file stays fast. */
const matchLimit = 5000

/** Every case-insensitive occurrence of `query` in `text`, line by line, in reading order; none for an empty query. */
const findMatches = (input: { readonly text: string; readonly query: string }): ReadonlyArray<Match> => {
  const needle = input.query.toLowerCase()
  if (needle === '') return []
  const found: Array<Match> = []
  const lines = input.text.split('\n')
  for (const [index, line] of lines.entries()) {
    const haystack = line.toLowerCase()
    let from = haystack.indexOf(needle)
    while (from !== -1 && found.length < matchLimit) {
      found.push({ line: index + 1, start: from, end: from + needle.length })
      from = haystack.indexOf(needle, from + needle.length)
    }
    if (found.length >= matchLimit) break
  }
  return found
}

/** A run of one line's text: its highlighter tone (null for plain) and, when a match covers it, which match. */
interface Piece<T> {
  readonly text: string
  readonly tone: T | null
  /** The index of the match (in the file's match list) this run belongs to; null outside every match. */
  readonly match: number | null
}

/**
 * One line's tokens cut at the edges of the matches on it, so a match draws as a mark over the colours without losing
 * them. `ranges` are this line's matches with their index in the whole file's list.
 */
const splitPieces = <T>(input: {
  readonly tokens: ReadonlyArray<{ readonly text: string; readonly tone: T | null }>
  readonly ranges: ReadonlyArray<{ readonly start: number; readonly end: number; readonly index: number }>
}): ReadonlyArray<Piece<T>> => {
  if (input.ranges.length === 0) return input.tokens.map(token => ({ text: token.text, tone: token.tone, match: null }))
  const cuts = [...new Set(input.ranges.flatMap(range => [range.start, range.end]))]
  const pieces: Array<Piece<T>> = []
  let offset = 0
  for (const token of input.tokens) {
    const end = offset + token.text.length
    const inside = cuts.filter(cut => cut > offset && cut < end)
    const edges = [offset, ...inside, end]
    for (const [at, from] of edges.slice(0, -1).entries()) {
      const to = edges[at + 1] ?? end
      const range = input.ranges.find(each => from >= each.start && to <= each.end)
      pieces.push({ text: token.text.slice(from - offset, to - offset), tone: token.tone, match: range?.index ?? null })
    }
    offset = end
  }
  return pieces
}

/** A path a Markdown link names, from the file it sits in: `../a.md` and `./b.md` resolve, `/c.md` is the workspace root's. */
const resolveLink = (input: { readonly from: string; readonly target: string }) => {
  const segments = input.target.startsWith('/') ? [] : input.from.split('/').slice(0, -1)
  for (const segment of input.target.split('/')) {
    if (segment === '..') segments.pop()
    else if (segment !== '.' && segment !== '') segments.push(segment)
  }
  return segments.join('/')
}

/**
 * A folder of the changed files as VS Code's Source Control "View as Tree" draws it: `path` is the folder's full path,
 * `label` what its row shows, several segments when single-child folders compact into one row (`src/queue`).
 */
export interface ChangedFolder<F> {
  readonly path: string
  readonly label: string
  readonly folders: ReadonlyArray<ChangedFolder<F>>
  readonly files: ReadonlyArray<F>
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

const buildFolder = <F extends { readonly path: string }>(path: string, files: ReadonlyArray<F>): ChangedFolder<F> => {
  const prefix = path === '' ? '' : `${path}/`
  const children = new Map<string, Array<F>>()
  const own: Array<F> = []
  for (const file of files) {
    const rest = file.path.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash === -1) own.push(file)
    else children.set(rest.slice(0, slash), [...(children.get(rest.slice(0, slash)) ?? []), file])
  }
  const folders = [...children.entries()]
    .sort(([one], [other]) => one.localeCompare(other))
    .map(([name, inside]) => compact(buildFolder(`${prefix}${name}`, inside), name))
  return { path, label: nameOf(path), folders, files: own.sort((one, other) => nameOf(one.path).localeCompare(nameOf(other.path))) }
}

/** A folder whose only child is one folder merges into it, its label growing a segment (`explorer.compactFolders`). */
const compact = <F>(folder: ChangedFolder<F>, label: string): ChangedFolder<F> => {
  const only = folder.folders[0]
  if (folder.files.length > 0 || folder.folders.length !== 1 || only === undefined) return { ...folder, label }
  return compact(only, `${label}/${only.label}`)
}

/** The changed files as a folder tree, folders first and by name at each level, single-child chains compacted. */
const changedTree = <F extends { readonly path: string }>(files: ReadonlyArray<F>): ChangedFolder<F> => buildFolder('', files)

/** The Files panel's pure text helpers, one namespace: find, the token split around matches, a change's line marks. */
export class FilesText {
  static readonly resolveLink = resolveLink
  static readonly changedTree = changedTree
  static readonly changeBlocks = changeBlocks
  static readonly findMatches = findMatches
  static readonly splitPieces = splitPieces
  static readonly lineChanges = lineChanges
}
