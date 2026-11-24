import { Marked, type Tokens } from 'marked'

/** One page of the site: where its markdown came from and where it lands. */
export interface Page {
  /** File name without extension under the site root (`pkg-kernel`). */
  readonly slug: string
  readonly title: string
  readonly section: 'Start' | 'Guides' | 'Reference' | 'Packages' | 'Plugins' | 'Apps'
  /** Repository-relative path of the source, for link resolution and the "source" link. */
  readonly source: string
  readonly markdown: string
}

export interface Rendered {
  readonly files: ReadonlyArray<readonly [string, string]>
  /** Repository-relative files pages link to outside the site: the caller checks they exist. */
  readonly repositoryLinks: ReadonlyArray<{ readonly page: string; readonly target: string }>
}

const sections: ReadonlyArray<Page['section']> = ['Start', 'Guides', 'Reference', 'Packages', 'Plugins', 'Apps']

const escapeHtml = (text: string) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')

/** GitHub's heading anchors, so `README.md#isolation-two-trust-tiers` links keep working in the site. */
const slugger = () => {
  const seen = new Map<string, number>()
  return (text: string) => {
    const base = text
      .toLowerCase()
      .replace(/<[^>]*>/gu, '')
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .trim()
      .replace(/\s/gu, '-')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}-${count}`
  }
}

/** `a/b/../c` → `a/c`, POSIX separators: page sources are repository-relative. */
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

const style = `
:root { color-scheme: light dark; --fg: #1d1d1f; --bg: #fff; --muted: #6e6e73; --line: #d2d2d7; --accent: #0a58ca; --code: #f5f5f7 }
@media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --bg: #161617; --muted: #a1a1a6; --line: #3a3a3c; --accent: #6ea8fe; --code: #1f1f21 } }
* { box-sizing: border-box }
body { margin: 0; font: 16px/1.55 system-ui, sans-serif; color: var(--fg); background: var(--bg); display: grid; grid-template-columns: 17rem 1fr }
nav { border-right: 1px solid var(--line); padding: 1rem; height: 100vh; overflow: auto; position: sticky; top: 0 }
nav h2 { font-size: .75rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); margin: 1.2rem 0 .3rem }
nav a { display: block; padding: .5rem .4rem; min-height: 44px; color: var(--fg); text-decoration: none; border-radius: 6px }
nav a[aria-current] { background: var(--code); font-weight: 600 }
main { padding: 1.5rem 2rem; max-width: 64rem; min-width: 0 }
a { color: var(--accent) }
pre, code { font: 13.5px/1.45 ui-monospace, monospace; background: var(--code); border-radius: 6px }
code { padding: .1em .3em }
pre { padding: .8rem; overflow: auto }
pre code { padding: 0; background: none }
table { border-collapse: collapse; display: block; overflow: auto; font-size: 14px }
th, td { border: 1px solid var(--line); padding: .35rem .5rem; text-align: left; vertical-align: top }
.source { color: var(--muted); font-size: 13px }
.menu { display: none }
@media (max-width: 760px) { body { display: flex; flex-direction: column } nav { order: 2; height: auto; position: static; border-right: 0; border-top: 1px solid var(--line) } main { padding: 1rem } .menu { display: flex; align-items: center; min-height: 44px; padding: 0 1rem; border-bottom: 1px solid var(--line) } }
`

const layout = (options: { readonly page: Page; readonly pages: ReadonlyArray<Page>; readonly body: string }) => {
  const nav = sections
    .map(section => {
      const links = options.pages.filter(page => page.section === section)
      if (links.length === 0) return ''
      return `<h2>${section}</h2>${links
        .map(page => `<a href="${page.slug}.html"${page.slug === options.page.slug ? ' aria-current="page"' : ''}>${escapeHtml(page.title)}</a>`)
        .join('')}`
    })
    .join('')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.page.title)} · maocode</title>
<style>${style}</style>
</head>
<body>
<a class="menu" href="#documentation">maocode · Menu</a>
<nav id="documentation" aria-label="Documentation"><a href="index.html"><strong>maocode</strong></a>${nav}</nav>
<main>
${options.body}
<p class="source">Source: <a href="../../${options.page.source}">${escapeHtml(options.page.source)}</a></p>
</main>
</body>
</html>
`
}

/**
 * Markdown to HTML with `marked` (GFM tables, fenced code), heading anchors, and links rewritten: a link to a file
 * the site renders goes to its page, anything else to the file in the checkout (`../../<path>` from `docs/dist`).
 */
const renderSite = (options: { readonly pages: ReadonlyArray<Page>; readonly extra?: ReadonlyArray<readonly [string, string]> }): Rendered => {
  const bySource = new Map(options.pages.map(page => [page.source, page] as const))
  const siteFiles = new Set((options.extra ?? []).map(([file]) => file))
  const repositoryLinks: Array<{ readonly page: string; readonly target: string }> = []
  const files = options.pages.map(page => {
    const anchor = slugger()
    const marked = new Marked({
      gfm: true,
      renderer: {
        heading(token: Tokens.Heading) {
          return `<h${token.depth} id="${anchor(token.text)}">${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`
        },
        link(token: Tokens.Link) {
          const text = this.parser.parseInline(token.tokens)
          const title = token.title === null || token.title === undefined ? '' : ` title="${escapeHtml(token.title)}"`
          return `<a href="${escapeHtml(resolveLink(page, token.href))}"${title}>${text}</a>`
        },
      },
    })
    const resolveLink = (from: Page, href: string) => {
      if (/^(?:[a-z]+:|#)/iu.test(href)) return href
      const [target = '', fragment] = href.split('#')
      if (siteFiles.has(target)) return href
      const resolved = normalize(`${directoryOf(from.source)}/${target}`)
      const hash = fragment === undefined ? '' : `#${fragment}`
      const linked = bySource.get(resolved) ?? bySource.get(normalize(`${resolved}/README.md`))
      if (linked !== undefined) return `${linked.slug}.html${hash}`
      repositoryLinks.push({ page: from.slug, target: resolved })
      return `../../${resolved}${hash}`
    }
    const body = marked.parse(page.markdown, { async: false })
    return [`${page.slug}.html`, layout({ page, pages: options.pages, body })] as const
  })
  return { files: [...files, ...(options.extra ?? [])], repositoryLinks }
}

/** `<!-- include: hello-plugin/src/plugin.ts -->` becomes that file as a fenced block: the guide shows the code its test runs. */
const expandIncludes = (markdown: string, read: (relative: string) => string | undefined) =>
  markdown.replace(/<!-- include: ([^\s]+) -->/gu, (_, file: string) => {
    const text = read(file)
    if (text === undefined) throw new Error(`the guide includes ${file}, which does not exist: fix the include path or restore the file`)
    const language = file.split('.').at(-1) ?? ''
    return `[\`${file}\`](${file})\n\n\`\`\`${language}\n${text.trimEnd()}\n\`\`\``
  })

/** The `## Golden rules` section of AGENTS.md, down to the next second-level heading. */
const goldenRules = (agents: string) => {
  const start = agents.indexOf('## Golden rules')
  if (start === -1) return '# Golden rules\n\nAGENTS.md has no "Golden rules" section.\n'
  const end = agents.indexOf('\n## ', start + 1)
  return `# Golden rules\n\nFrom AGENTS.md: the user's \`MUST\`s every change keeps.\n\n${agents.slice(start + '## Golden rules'.length, end === -1 ? undefined : end).trim()}\n`
}

/** The static site: render pages to HTML, expand the guide's includes, extract AGENTS.md's golden rules. */
export const Site = { render: renderSite, expandIncludes, goldenRules }
