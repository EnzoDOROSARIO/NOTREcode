import { TextKit } from '@notrecode/runtime-contracts/text'
import { Effect, type FileSystem, Option, type Path } from 'effect'

/**
 * No clean-up deletes a picture or a page: nothing records whether a person has looked at one yet, so every one counts as
 * not reviewed (owner, 2026-12-24 for pictures, 2026-12-25 for pages). Only a person or a call that names that one file
 * deletes it. A screen recording is the same kind of evidence as a picture and is kept the same way.
 */

const extensions: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'heic', 'tiff', 'bmp', 'mp4', 'webm', 'mov'])

/** Folders an install or the version control writes: a picture in one is somebody's package, not work waiting for a look. */
const skipped: ReadonlySet<string> = new Set(['node_modules', '.git', '.jj'])

/** The most entries one folder is walked for: past it the folder is a doubt, and a doubt keeps it. */
const maxEntries = 20_000

const isPictureFile = (name: string) => extensions.has(name.slice(name.lastIndexOf('.') + 1).toLowerCase())

const pages: ReadonlySet<string> = new Set(['html', 'htm'])
const reports: ReadonlySet<string> = new Set(['md', 'pdf'])

const endsIn = (kinds: ReadonlySet<string>, name: string) => kinds.has(name.slice(name.lastIndexOf('.') + 1).toLowerCase())

const isPage = (name: string) => endsIn(pages, name)

/** A drawing counts where a folder is kept for what a person looks at; it is no sign that a build folder holds evidence. */
const isDrawing = (name: string) => name.toLowerCase().endsWith('.svg')

/** What a person looks at on a screen: a picture, a recording, a drawing or a page. */
const isLookedAt = (name: string) => isPictureFile(name) || isDrawing(name) || isPage(name)

/** The media types a person looks at, as they start: pictures, recordings, pages and diagrams. */
const lookedAtTypes: ReadonlyArray<string> = ['image/', 'video/', 'text/html', 'application/xhtml+xml', 'text/vnd.mermaid']

/** Whether a stored file is a picture, a recording or a page, by its media type or by its name: a page stored as plain text is still one. */
const isPicture = (file: { readonly mediaType: string; readonly name: string | null }) =>
  lookedAtTypes.some(type => file.mediaType.toLowerCase().startsWith(type)) || (file.name !== null && isLookedAt(file.name))

/** What a folder holds as far as pictures and pages go: how many, or null when it could not be read to its end. */
interface Found {
  readonly count: number | null
  readonly blocker: string | null
}

const doubt = (root: string, why: string): Found => ({
  count: null,
  blocker: `${root} ${why}, so nobody can tell whether it holds pictures or pages you have not looked at. Look through that folder, then delete it yourself.`,
})

interface Deps {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

/** The names of the files looked for under a folder, sorted, or why the folder could not be read to its end. */
type Listed = { readonly names: ReadonlyArray<string>; readonly doubt: null } | { readonly names: null; readonly doubt: string }

const unread = (why: string): Listed => ({ names: null, doubt: why })

/** Lists the files under `root` that `matches` picks, links not followed: a link is deleted as itself, never the file it names. */
const listWhere = Effect.fn('leftovers pictures list')(function* (
  deps: Deps,
  root: string,
  search: { readonly limit: number; readonly matches: (name: string) => boolean },
): Effect.fn.Return<Listed> {
  const waiting = [root]
  const names: Array<string> = []
  let seen = 0
  for (let directory = waiting.pop(); directory !== undefined; directory = waiting.pop()) {
    const entries = yield* deps.fs.readDirectoryEntries(directory).pipe(Effect.option)
    if (Option.isNone(entries)) {
      // A folder that is already gone holds nothing; one that is there and cannot be read is a doubt.
      if (!(yield* deps.fs.exists(directory).pipe(Effect.orElseSucceed(() => true)))) continue
      return unread(`has a folder that cannot be read (${directory})`)
    }
    seen += entries.value.length
    if (seen > search.limit) return unread(`holds more than ${search.limit} files`)
    for (const entry of entries.value) {
      const full = deps.path.join(directory, entry.name)
      if (entry.type === 'Directory' && !skipped.has(entry.name)) waiting.push(full)
      // Some file systems do not say what an entry is: its name alone then keeps it.
      if (entry.type !== 'Directory' && entry.type !== 'SymbolicLink' && search.matches(entry.name)) names.push(deps.path.relative(root, full))
      if (entry.type === 'Unknown' && !search.matches(entry.name)) return unread(`has an entry of an unknown kind (${full})`)
    }
  }

  return { names: names.toSorted(), doubt: null }
})

/** The pictures and recordings under `root`, for a clean-up that moves them aside. */
const list = (deps: Deps, root: string, limit: number = maxEntries) => listWhere(deps, root, { limit, matches: isPictureFile })

/** What `root` holds as far as pictures and pages go, in the words a clean-up shows. */
const inFolder = Effect.fn('leftovers pictures in folder')(function* (deps: Deps, root: string): Effect.fn.Return<Found> {
  const { names, doubt: why } = yield* listWhere(deps, root, { limit: maxEntries, matches: isLookedAt })
  if (names === null) return doubt(root, why)
  const [first] = names
  if (first === undefined) return { count: 0, blocker: null }
  const more = names.length === 1 ? '' : ` and ${names.length - 1} more`
  const pageCount = names.filter(isPage).length
  const holds = [
    { count: names.length - pageCount, one: 'picture' },
    { count: pageCount, one: 'page' },
  ]
    .filter(({ count }) => count > 0)
    .map(TextKit.plural)
    .join(', ')

  return {
    count: names.length,
    blocker: `${root} holds ${holds} (${first}${more}). No clean-up deletes pictures or pages: look at them, then delete that folder yourself.`,
  }
})

export class Pictures {
  static readonly is = isPicture
  static readonly isFile = isPictureFile
  static readonly list = list
  static readonly inFolder = inFolder
}

/** `2 pictures, 1 page, 1 report`: what a person may still want to read among these files, or null when it is none of the three. */
const said = (names: ReadonlyArray<string>): string | null => {
  const counts = [
    { count: names.filter(isPictureFile).length, one: 'picture' },
    { count: names.filter(isPage).length, one: 'page' },
    { count: names.filter(name => endsIn(reports, name)).length, one: 'report' },
  ].filter(({ count }) => count > 0)

  return counts.length === 0 ? null : counts.map(TextKit.plural).join(', ')
}

/** The files a person reads: every clean-up that names files counts them with the same words. */
export class ReadingFiles {
  static readonly is = (name: string) => isPictureFile(name) || isPage(name) || endsIn(reports, name)
  static readonly isPage = isPage
  static readonly said = said
}
