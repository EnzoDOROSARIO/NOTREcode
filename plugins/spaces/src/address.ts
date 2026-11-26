import { Result } from 'effect'
import { PageNotFound } from './contracts.ts'

/**
 * Page addressing, pure: a space's slug and its pages' slugs form the path agents and scripted tests hold
 * (`launch/plan/risks`), and a page uuid always resolves too. Slugs are derived from titles, made unique among their
 * siblings, and never change on a rename, so a path someone already wrote keeps working.
 */

/** The fields resolution needs of a page: its identity, its parent and the path the store computed. */
export interface AddressNode {
  readonly id: string
  readonly parentId: string | null
  readonly slug: string
  readonly title: string
  /** `<space-slug>/<page-slug>[/<child-slug>…]`. */
  readonly path: string
}

/** Path segments a slug may hold: letters and digits of any script, joined by single dashes. */
const maxSlugLength = 64

/**
 * A title's slug: accents folded, case lowered, everything that is not a letter or a digit collapsed to one dash. A title
 * with no letter or digit (`???`) still gets `page`, and a long title is capped so a path stays short.
 */
const slugOf = (title: string): string => {
  const normalized = title.normalize('NFKD').replace(/\p{M}/gu, '')
  const dashed = normalized
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+/u, '')
  const capped = [...dashed].slice(0, maxSlugLength).join('').replace(/-+$/u, '')
  return capped.length > 0 ? capped : 'page'
}

/** The base slug, or the first free `-2`, `-3`… so two pages of one title both exist and both have a path. */
const uniqueSlug = (base: string, taken: ReadonlyArray<string>): string => {
  const used = new Set(taken)
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

const normalizedPath = (path: string) => path.replace(/\/+$/u, '').toLowerCase()

const listed = (paths: ReadonlyArray<string>): string => (paths.length === 0 ? 'none yet' : paths.slice(0, 10).join(', '))

/**
 * The page a path or a uuid names. A missing segment fails `PageNotFound` with the pages that do exist under the closest
 * match, so the caller learns the sibling it probably meant without another read.
 */
const resolvePage = (input: { readonly page: string; readonly pages: ReadonlyArray<AddressNode> }): Result.Result<AddressNode, PageNotFound> => {
  const byId = input.pages.find(node => node.id === input.page)
  if (byId !== undefined) return Result.succeed(byId)
  const requested = normalizedPath(input.page)
  const byPath = requested.length === 0 ? undefined : input.pages.find(node => normalizedPath(node.path) === requested)
  if (byPath !== undefined) return Result.succeed(byPath)
  return Result.fail(missingPage({ page: input.page, requested, pages: input.pages }))
}

const missingPage = (input: { readonly page: string; readonly requested: string; readonly pages: ReadonlyArray<AddressNode> }) => {
  // The deepest page whose path prefixes the request is the parent the caller meant; its children are the candidates.
  const parent = input.pages
    .filter(node => input.requested.startsWith(`${normalizedPath(node.path)}/`))
    .sort((first, second) => second.path.length - first.path.length)[0]
  const spaceSlug = (parent?.path ?? input.pages[0]?.path ?? input.requested).split('/')[0] ?? 'launch'
  const siblings = (
    parent === undefined ? input.pages.filter(node => node.path.split('/').length === 2) : input.pages.filter(node => node.parentId === parent.id)
  ).map(node => node.path)
  const where = parent === undefined ? 'in this space' : `under \`${parent.path}\` (parent: "${parent.path}")`
  const create = `spaces.page.create { space: "${spaceSlug}", ${parent === undefined ? '' : `parent: "${parent.path}", `}title: "…" }`
  return new PageNotFound({
    page: input.page,
    hint: `no page at \`${input.page}\`. Pages ${where}: ${listed(siblings)}. Create it with ${create}, or list the tree with spaces.get { space: "${spaceSlug}" }.`,
  })
}

/** The page addressing contract, in one namespace so a caller sees every helper a path needs. */
export const PageAddresses = { slugOf, uniqueSlug, resolvePage } as const
