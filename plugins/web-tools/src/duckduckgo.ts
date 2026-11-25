import { type DefaultTreeAdapterTypes, defaultTreeAdapter as tree, parse } from 'parse5'

/**
 * The DuckDuckGo HTML results page, parsed with parse5. Entirely separate from `providers.ts` so parse5 loads only when the
 * DuckDuckGo provider actually runs, with no import cycle between the two (plans/03-harness.md "Performance budgets").
 *
 * DuckDuckGo's markup is scraped, so it is the least stable provider; `.result` blocks hold `a.result__a` and
 * `.result__snippet`, and ads (`result--ad`) are skipped.
 */

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

/** One scraped result, before snippet clean-up: the caller turns it into a `SearchHit` (title/url/snippet text). */
interface DuckDuckGoHit {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

/** Deeper nesting than this is dropped: a hostile page cannot overflow the stack. */
const maxDepth = 200

const classes = (element: Element) => (tree.getAttrList(element).find(attr => attr.name === 'class')?.value ?? '').split(/\s+/u).filter(name => name !== '')

const descendants = (node: Node, depth = 0): ReadonlyArray<Element> =>
  depth > maxDepth || !('childNodes' in node)
    ? []
    : tree.getChildNodes(node).flatMap(child => (tree.isElementNode(child) ? [child, ...descendants(child, depth + 1)] : []))

const textOf = (node: Node, depth = 0): string => {
  if (depth > maxDepth) return ''
  if (tree.isTextNode(node)) return tree.getTextNodeContent(node)
  if (!('childNodes' in node)) return ''
  return tree
    .getChildNodes(node)
    .map(child => textOf(child, depth + 1))
    .join('')
}

/** DuckDuckGo wraps result links as `//duckduckgo.com/l/?uddg=<target>`; the target is the hit. */
const unwrapDuckLink = (href: string) => {
  const absolute = href.startsWith('//') ? `https:${href}` : href
  if (!URL.canParse(absolute)) return undefined
  const url = new URL(absolute)
  const target = url.hostname.endsWith('duckduckgo.com') ? url.searchParams.get('uddg') : absolute
  return target !== null && URL.canParse(target) && /^https?:/u.test(target) ? target : undefined
}

/** Parses the DuckDuckGo HTML results page: `.result` blocks (ads skipped), `a.result__a` and `.result__snippet`. */
export const parseDuckDuckGo = (html: string): ReadonlyArray<DuckDuckGoHit> =>
  descendants(parse(html))
    .filter(element => classes(element).includes('result') && !classes(element).includes('result--ad'))
    .flatMap(result => {
      const inner = descendants(result)
      const link = inner.find(element => tree.getTagName(element) === 'a' && classes(element).includes('result__a'))
      const href = link === undefined ? undefined : tree.getAttrList(link).find(attr => attr.name === 'href')?.value
      const url = href === undefined ? undefined : unwrapDuckLink(href)
      if (link === undefined || url === undefined) return []
      const snippet = inner.find(element => classes(element).includes('result__snippet'))
      return [{ title: textOf(link), url, snippet: snippet === undefined ? '' : textOf(snippet) }]
    })
