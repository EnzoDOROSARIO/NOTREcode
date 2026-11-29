/**
 * The Starlight content tree, generated before `astro build`: every page renders from its source of truth (README,
 * PRINCIPLES, AGENTS, the guide, the checked-in reference, the catalog), never from a hand-copied page.
 */

/** One page of the site. `route` is its URL path without slashes (`catalog/goals`); `''` is the front page. */
export interface SitePage {
  readonly route: string
  readonly title: string
  /** Repository-relative path of the markdown's source: relative links resolve from its directory. */
  readonly source: string
  readonly markdown: string
  readonly order?: number
  readonly label?: string
  readonly badge?: { readonly text: string; readonly variant: 'note' | 'tip' | 'caution' | 'success' | 'danger' | 'default' }
  /** Excluded from the search index (machine-generated tables that drown real hits). */
  readonly unsearchable?: boolean
}

/** What a repository path is: the rewriter links a file and a directory differently, and reports a missing one. */
export type PathKind = 'file' | 'directory' | undefined

interface Generated {
  /** Content files under `src/content/docs/`, by relative path. */
  readonly pages: ReadonlyArray<readonly [string, string]>
  /** Repository files the pages show (screenshots), with their file name under `public/media/` (served at `/media/<name>`). */
  readonly media: ReadonlyArray<readonly [repositoryPath: string, fileName: string]>
  /** Links to repository paths that do not exist: the build fails with these. */
  readonly missing: ReadonlyArray<{ readonly page: string; readonly target: string }>
}

export const forgeUrl = 'https://github.com/astahmer/maocode'

const imageExtensions = /\.(?:png|jpe?g|gif|webp|svg)$/iu

const normalize = (path: string) => {
  const parts: Array<string> = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}
const directoryOf = (path: string) => path.split('/').slice(0, -1).join('/')

/** A copied image's file name under `public/media/`: `apps/web/artifacts/x.png` → `apps-web-artifacts-x.png`. */
const mediaName = (repositoryPath: string) => repositoryPath.replace(/\//gu, '-')

interface LinkContext {
  readonly page: SitePage
  readonly routes: ReadonlyMap<string, string>
  /** Repository paths the site serves itself (the operations' JSON Schemas): path → URL. */
  readonly served: ReadonlyMap<string, string>
  readonly kind: (repositoryPath: string) => PathKind
  readonly media: Map<string, string>
  readonly missing: Array<{ readonly page: string; readonly target: string }>
}

const routeUrl = (route: string) => (route === '' ? '/' : `/${route}/`)

/** A link as written in a source file, resolved for the site: a rendered page, a served file, a copied image or the forge. */
const resolveLink = (context: LinkContext, href: string) => {
  if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/iu.test(href)) return href
  const [rawTarget = '', fragment] = href.split('#')
  const target = rawTarget.split('?')[0] ?? ''
  const hash = fragment === undefined ? '' : `#${fragment}`
  const resolved = normalize(`${directoryOf(context.page.source)}/${target}`)
  const route = context.routes.get(resolved) ?? context.routes.get(normalize(`${resolved}/README.md`))
  if (route !== undefined) return `${routeUrl(route)}${hash}`
  const served = context.served.get(resolved)
  if (served !== undefined) return served
  const kind = context.kind(resolved)
  if (kind === undefined) {
    context.missing.push({ page: context.page.route, target: resolved })
    return `${forgeUrl}/blob/main/${resolved}${hash}`
  }
  if (kind === 'file' && imageExtensions.test(resolved)) {
    context.media.set(resolved, mediaName(resolved))
    return `/media/${mediaName(resolved)}`
  }
  return `${forgeUrl}/${kind === 'directory' ? 'tree' : 'blob'}/main/${resolved}${hash}`
}

/** Rewrite inline links, images, reference definitions and HTML `href`/`src`, skipping fenced blocks and code spans. */
const rewriteLinks = (context: LinkContext, markdown: string) => {
  let fence: string | undefined
  return markdown
    .split('\n')
    .map(line => {
      const opener = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1]
      if (fence !== undefined) {
        if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length && line.trim() === opener) fence = undefined
        return line
      }
      if (opener !== undefined) {
        fence = opener
        return line
      }
      const definition = /^(\s{0,3}\[[^\]]+\]:\s+)(\S+)(.*)$/u.exec(line)
      if (definition !== null) return `${definition[1]}${resolveLink(context, definition[2] ?? '')}${definition[3]}`
      return line
        .split(/(`+[^`]*`+)/u)
        .map(part =>
          part.startsWith('`')
            ? part
            : part
                .replace(/(\]\()(<[^>]+>|[^)\s]+)((?:\s+"[^"]*")?\))/gu, (_, open: string, href: string, close: string) => {
                  const bare = href.startsWith('<') ? href.slice(1, -1) : href
                  return `${open}${resolveLink(context, bare)}${close}`
                })
                .replace(/(\s(?:href|src)=")([^"]+)(")/gu, (_, open: string, href: string, close: string) => `${open}${resolveLink(context, href)}${close}`),
        )
        .join('')
    })
    .join('\n')
}

/** The page's own `# Title` line goes: Starlight prints the front-matter title. */
const withoutTitle = (markdown: string) => markdown.replace(/^\s*#\s+[^\n]*\n/u, '')

/** The Starlight `sidebar` front-matter entry a page contributes, built only from the fields it sets. */
interface SidebarEntry {
  order?: number
  label?: string
  badge?: SitePage['badge']
}

const frontMatter = (page: SitePage) => {
  const sidebar: SidebarEntry = {}
  if (page.order !== undefined) sidebar.order = page.order
  if (page.label !== undefined) sidebar.label = page.label
  if (page.badge !== undefined) sidebar.badge = page.badge
  const lines = [
    '---',
    `title: ${JSON.stringify(page.title)}`,
    ...(Object.keys(sidebar).length === 0 ? [] : [`sidebar: ${JSON.stringify(sidebar)}`]),
    ...(page.unsearchable === true ? ['pagefind: false'] : []),
    `editUrl: ${JSON.stringify(`${forgeUrl}/edit/main/${page.source}`)}`,
    '---',
    '',
  ]
  return lines.join('\n')
}

/** Every page as a content file plus the media it embeds; routes are claimed by their source for link resolution. */
const generate = (options: {
  readonly pages: ReadonlyArray<SitePage>
  readonly served: ReadonlyMap<string, string>
  readonly kind: (repositoryPath: string) => PathKind
}): Generated => {
  const routes = new Map<string, string>()
  for (const page of options.pages) if (!routes.has(page.source)) routes.set(page.source, page.route)
  const media = new Map<string, string>()
  const missing: Array<{ readonly page: string; readonly target: string }> = []
  const pages = [...options.pages]
    .sort((left, right) => (left.route < right.route ? -1 : left.route > right.route ? 1 : 0))
    .map(page => {
      const body = rewriteLinks({ page, routes, served: options.served, kind: options.kind, media, missing }, withoutTitle(page.markdown))
      return [`${page.route === '' ? 'index' : page.route}.md`, `${frontMatter(page)}${body.trim()}\n`] as const
    })
  return { pages, media: [...media].sort(([left], [right]) => (left < right ? -1 : 1)), missing }
}

export const Starlight = { generate }
