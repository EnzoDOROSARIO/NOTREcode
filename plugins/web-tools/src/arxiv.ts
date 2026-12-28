import { type DefaultTreeAdapterTypes, defaultTreeAdapter as tree, parse } from 'parse5'
import { Effect } from 'effect'
import { WebSearchFailed } from './contracts.ts'
import type { SearchHit } from './contracts.ts'
import { ProviderResults } from './provider-call.ts'

/**
 * The arXiv Atom answer, parsed with parse5. Kept in its own module so parse5 loads only when the arXiv index actually
 * runs, the same way DuckDuckGo does.
 */

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

const maxDepth = 200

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

const collapsed = (text: string) => text.replace(/\s+/gu, ' ').trim()

const attr = (element: Element, name: string) => tree.getAttrList(element).find(each => each.name === name)?.value

/** Parses the Atom feed into search hits; anything without a `<feed>` is an unexpected answer, not an empty list. */
export const parseArxiv = (xml: string, provider: string): Effect.Effect<ReadonlyArray<SearchHit>, WebSearchFailed> => {
  const feed = descendants(parse(xml)).find(element => tree.getTagName(element) === 'feed')
  if (feed === undefined)
    return Effect.fail(
      ProviderResults.failed(
        provider,
        `${provider} returned an unexpected response`,
        'The provider changed its API; report it, and list another provider first meanwhile.',
      ),
    )
  const hits = descendants(feed)
    .filter(element => tree.getTagName(element) === 'entry')
    .flatMap(entry => {
      const parts = descendants(entry)
      const field = (name: string) => {
        const found = parts.find(element => tree.getTagName(element) === name)
        return found === undefined ? '' : collapsed(textOf(found))
      }
      const alternate = parts.find(element => tree.getTagName(element) === 'link' && attr(element, 'rel') === 'alternate')
      const url = attr(alternate ?? entry, 'href') ?? (alternate === undefined ? field('id') : '')
      if (url === '') return []
      return [
        ProviderResults.hit({
          title: field('title'),
          url,
          snippet: field('summary'),
          publishedAt: field('published') || field('updated') || null,
        }),
      ]
    })
  return Effect.succeed(hits)
}
