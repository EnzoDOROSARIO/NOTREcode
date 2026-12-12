import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The Spaces screen (VISION 24, the TUI half, read-only): a space is a titled tree of Markdown pages that people and
 * agents edit together. `/spaces` lists the spaces, Enter opens the picked one's tree (`spaces.get`, indented, with each
 * page's path), `/` and a space's slug walk that tree row by row, `r` reads the picked page's Markdown and `h` its
 * history. Editing stays where a person sees the merge: the web panel and the CLI.
 *
 * The screen contract binds one operation to one key, and the tree and its pages are two, so reading a page is `r` and
 * not Enter: Enter opens what the picked row belongs to.
 */

/** One space as `spaces.list` and `spaces.get` answer it: the fields this screen shows, read once at the boundary. */
const Space = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  scope: Schema.Struct({ kind: Schema.Literals(['thread', 'project', 'team']), ref: Schema.NullOr(Schema.String) }),
  updatedAt: Schema.Int,
})

/** One page without its body: the tree's own metadata, its path being the address agents hold. */
const Page = Schema.Struct({
  id: Schema.String,
  spaceId: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  title: Schema.String,
  path: Schema.String,
  position: Schema.Int,
})

const SpaceList = Schema.Struct({ spaces: Schema.Array(Space) })
const SpaceTree = Schema.Struct({ space: Space, pages: Schema.Array(Page) })

/** What `spaces.page.read` answers: the body, the version a whole-body write must pass, and the newest revision. */
const PageView = Schema.Struct({
  page: Page,
  text: Schema.String,
  version: Schema.Int,
  rev: Schema.Int,
  truncated: Schema.Boolean,
  links: Schema.Array(Schema.Struct({ thread: Schema.String, message: Schema.NullOr(Schema.String), at: Schema.Int })),
})

const PageHistory = Schema.Struct({
  page: Page,
  revisions: Schema.Array(
    Schema.Struct({
      rev: Schema.Int,
      at: Schema.Int,
      author: Schema.String,
      kind: Schema.Literals(['agent', 'human', 'restore']),
      text: Schema.String,
    }),
  ),
})

/** What a row's actions take their input from: the space it belongs to, the page it is, or both. */
const RowData = Schema.Struct({ space: Schema.optionalKey(Schema.String), page: Schema.optionalKey(Schema.String) })

const dataOf = (row: ScreenRow) => ScreenSpecs.decode(RowData, row.data)

const spaceOf = (row: ScreenRow): string => {
  const { space } = dataOf(row)
  if (space === undefined) throw new Error('there is no space yet: notre spaces create --title "…" --scope team writes the first one')
  return space
}

const pageOf = (row: ScreenRow): string => {
  const { page } = dataOf(row)
  if (page === undefined) throw new Error("no page on this row: press / and a space's slug to walk its pages, then r on one of them")
  return page
}

/** The scopes in the order the plugin declares them: Tab walks the screen this way. */
const scopeOrder: ReadonlyArray<string> = ['thread', 'project', 'team']

const scopeText = (scope: Schema.Schema.Type<typeof Space>['scope']): string => (scope.ref === null ? scope.kind : `${scope.kind} ${scope.ref}`)

const pagesText = (count: number) => TextKit.plural({ count: count, one: 'page' })

/**
 * The spaces, grouped by scope, newest first inside each: a tie on the millisecond falls back to the slug, so the order
 * never depends on a space's id (which is random) and the frame a reader sees is stable.
 */
const order = (left: Schema.Schema.Type<typeof Space>, right: Schema.Schema.Type<typeof Space>): number =>
  scopeOrder.indexOf(left.scope.kind) - scopeOrder.indexOf(right.scope.kind) ||
  right.updatedAt - left.updatedAt ||
  (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0)

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { spaces } = ScreenSpecs.decode(SpaceList, output)
  // No space at all: one row names the command that writes the first one, instead of an empty list whose keys do nothing.
  if (spaces.length === 0) return [{ key: 'empty', label: 'No space yet', detail: 'notre spaces create --title "…" --scope team', section: '', data: {} }]
  return spaces.toSorted(order).map(space => ({
    key: space.id,
    label: `▭ ${space.title}`,
    detail: `${space.slug} · ${scopeText(space.scope)}`,
    section: space.scope.kind,
    data: { space: space.slug },
  }))
}

/** One page of a tree with where it sits: its depth, its children, and the root page whose section it belongs to. */
interface Entry {
  readonly page: Schema.Schema.Type<typeof Page>
  readonly depth: number
  readonly children: number
  readonly root: string
}

/**
 * The tree in reading order: siblings by their position (the order of creation), each parent followed by its children
 * indented under it. A page whose parent is missing (a removal that raced the read) starts its own line at the left.
 */
const treeOf = (pages: ReadonlyArray<Schema.Schema.Type<typeof Page>>): ReadonlyArray<Entry> => {
  const byParent = new Map<string | null, Array<Schema.Schema.Type<typeof Page>>>()
  for (const page of pages) {
    const siblings = byParent.get(page.parentId) ?? []
    siblings.push(page)
    byParent.set(page.parentId, siblings)
  }
  for (const siblings of byParent.values())
    siblings.sort((first, second) => first.position - second.position || (first.path < second.path ? -1 : first.path > second.path ? 1 : 0))
  const walk = (parentId: string | null, depth: number, root: string): ReadonlyArray<Entry> =>
    (byParent.get(parentId) ?? []).flatMap(page => {
      const name = depth === 0 ? page.title : root
      return [{ page, depth, children: (byParent.get(page.id) ?? []).length, root: name }, ...walk(page.id, depth + 1, name)]
    })
  const walked = walk(null, 0, '')
  const visited = new Set(walked.map(entry => entry.page.id))
  // An orphan (its parent is gone) is drawn at the left rather than dropped from the tree.
  const orphans = pages.filter(page => !visited.has(page.id)).map(page => ({ page, depth: 0, children: 0, root: page.title }))
  return [...walked, ...orphans]
}

const treeRows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { space, pages } = ScreenSpecs.decode(SpaceTree, output)
  // A space with no page: one row names the command that writes the first one.
  if (pages.length === 0)
    return [
      {
        key: 'empty',
        label: 'No page in this space',
        detail: `notre spaces page create --space ${space.slug} --title "…"`,
        section: 'pages',
        data: { space: space.slug },
      },
    ]
  return treeOf(pages).map(entry => ({
    key: entry.page.id,
    label: `${'  '.repeat(entry.depth)}${entry.children === 0 ? '▪' : '▾'} ${entry.page.title}`,
    detail: `${entry.page.path}${entry.children === 0 ? '' : ` · ${pagesText(entry.children)}`}`,
    section: entry.root,
    data: { space: space.slug, page: entry.page.path },
  }))
}

/** The whole tree of one space as text: what Enter opens, so a reader sees every path at once. */
const treeText = (output: Schema.Json): string => {
  const { space, pages } = ScreenSpecs.decode(SpaceTree, output)
  const head = `${space.title} · ${space.slug} · ${scopeText(space.scope)}`
  if (pages.length === 0) return [head, '', `no page yet: notre spaces page create --space ${space.slug} --title "…"`].join('\n')
  return [head, '', pagesText(pages.length), '', ...treeOf(pages).map(entry => `${'  '.repeat(entry.depth)}▪ ${entry.page.title}  ${entry.page.path}`)].join(
    '\n',
  )
}

/** A body line that only holds a media reference: a terminal draws no image, so the line says `[media]` and its alt. */
const mediaOnly = /^!\[(?<alt>[^\]]*)\]\(artifact:[^)]*\)$/u

const bodyLine = (line: string): string => {
  const match = mediaOnly.exec(line.trim())
  return match === null ? line : `[media] ${match.groups?.['alt'] ?? ''}`.trimEnd()
}

/** A page is Markdown: the read view shows the text as stored, with each media line named instead of drawn. */
const pageText = (output: Schema.Json): string => {
  const view = ScreenSpecs.decode(PageView, output)
  const meta = `rev ${view.rev} · version ${view.version} · ${view.text.length} characters${view.truncated ? ' · truncated' : ''}`
  const threads = [...new Set(view.links.map(link => link.thread))]
  const flat = view.text.replace(/\n$/u, '')
  const body = flat === '' ? ['(no text yet)'] : flat.split('\n').map(bodyLine)
  return [`${view.page.title} · ${view.page.path}`, meta, ...(threads.length === 0 ? [] : [`linked by ${threads.join(', ')}`]), '', ...body].join('\n')
}

/** One line per revision, newest first: who wrote it, why, and how big it is. */
const historyText = (output: Schema.Json): string => {
  const history = ScreenSpecs.decode(PageHistory, output)
  const head = `${history.page.title} · ${history.page.path}`
  if (history.revisions.length === 0) return [head, '', 'no revision yet: the page has not been edited'].join('\n')
  return [
    head,
    '',
    `${TextKit.plural({ count: history.revisions.length, one: 'revision' })}, newest first`,
    '',
    ...history.revisions.map(revision => `rev ${revision.rev} · ${revision.kind} · ${revision.author} · ${revision.text.length} characters`),
    '',
    'notre spaces page restore --rev N rewinds it',
  ].join('\n')
}

/**
 * `/spaces`: Enter opens the picked space's tree, `/` and a slug walk the pages of one space, `r` reads the picked page
 * and `h` its history. Every key runs an operation the kernel exposes, so the same screen works on a remote connection
 * that offers them; nothing here writes, renames or removes.
 */
const spacesScreen: ScreenSpec = {
  id: 'spaces',
  title: 'Spaces',
  slash: 'spaces',
  load: { operation: 'spaces.list', input: () => ({}) },
  filter: { operation: 'spaces.get', input: query => ({ space: query }), rows: treeRows },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Tree',
      operation: 'spaces.get',
      input: row => ({ space: spaceOf(row) }),
      confirm: false,
      after: 'result',
      format: treeText,
    },
    {
      key: 'r',
      label: 'Read',
      operation: 'spaces.page.read',
      input: row => ({ page: pageOf(row) }),
      confirm: false,
      after: 'result',
      format: pageText,
    },
    {
      key: 'h',
      label: 'History',
      operation: 'spaces.page.history',
      input: row => ({ page: pageOf(row), limit: 50 }),
      confirm: false,
      after: 'result',
      format: historyText,
    },
  ],
}

export default spacesScreen
