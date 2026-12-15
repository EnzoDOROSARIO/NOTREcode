import { FileUrls } from '@notrecode/host/paths'
import { UiSource } from '@notrecode/webmcp/ui-source'
import type { Plugin } from 'vite'

/**
 * Dev server only: every Effect UI element builder (`h.div`, `h.button`, …) gets `data-notre-source="<path>:<line>"` and
 * the `Html.component` name defined around it, so a picked element names the file an agent edits (plans/work/
 * visual-editing.md V3). Effect UI exposes no DOM ↔ instance link, so the definition site is stamped, as React's
 * `_debugSource`, LocatorJS and `vite-plugin-vue-inspector` do. `apply: 'serve'`: a build never runs it.
 */

const elementTags = new Set(
  (
    'a abbr article aside audio b blockquote button canvas caption code col colgroup details dialog div dl dd dt em fieldset ' +
    'figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input kbd label legend li main mark menu meter nav ' +
    'ol optgroup option output p pre progress section select small span strong sub summary sup table tbody td textarea tfoot ' +
    'th thead time tr u ul video'
  ).split(' '),
)

const builder = /(?<![\w$.])h\.(?<tag>[a-z][a-z0-9]*)(?![\w$])(?!\s*[:=(])/gu
const component = /Html\.component\(\s*\{\s*name:\s*['"`](?<name>[^'"`]+)['"`]/gu

/** Relative imports, static and lazy: the view files a component file draws with. */
const relativeImport = /(?:\bfrom\s*|\bimport\s*\(\s*)['"](?<spec>\.{1,2}\/[^'"]+)['"]/gu

const quoted = (value: string) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`

/**
 * Which offsets of `code` are text rather than code: inside a quoted string, a template's literal part or a comment. A
 * kit entry's `usage` string names builders (`'h.div.class(…)'`), and a stamp written there broke its quotes. A
 * template's `${…}` is code again. Regex literals are not told apart: one holding a quote is rare in a view file.
 */
const textMask = (code: string): Uint8Array => {
  const text = new Uint8Array(code.length)
  /** Open template literals, each with the brace depth of the `${…}` it is inside (-1: in its literal part). */
  const templates: Array<number> = []
  let quote: string | undefined
  let comment: 'line' | 'block' | undefined
  for (let index = 0; index < code.length; index++) {
    const char = code[index]
    const next = code[index + 1]
    if (comment === 'line') {
      text[index] = 1
      if (char === '\n') comment = undefined
      continue
    }
    if (comment === 'block') {
      text[index] = 1
      if (char === '*' && next === '/') {
        text[index + 1] = 1
        index++
        comment = undefined
      }
      continue
    }
    if (quote !== undefined) {
      text[index] = 1
      if (char === '\\') {
        text[index + 1] = 1
        index++
      } else if (char === quote) quote = undefined
      continue
    }
    const template = templates.at(-1)
    if (template === -1) {
      text[index] = 1
      if (char === '\\') {
        text[index + 1] = 1
        index++
      } else if (char === '`') templates.pop()
      else if (char === '$' && next === '{') {
        text[index + 1] = 1
        index++
        templates[templates.length - 1] = 0
      }
      continue
    }
    if (char === '/' && next === '/') comment = 'line'
    else if (char === '/' && next === '*') comment = 'block'
    else if (char === "'" || char === '"') quote = char
    else if (char === '`') templates.push(-1)
    else if (template !== undefined && char === '{') templates[templates.length - 1] = template + 1
    else if (template !== undefined && char === '}') templates[templates.length - 1] = template === 0 ? -1 : template - 1
    if (comment !== undefined || quote !== undefined || templates.at(-1) === -1) text[index] = 1
  }
  return text
}

const componentsIn = (code: string) => [...code.matchAll(component)].map(found => ({ at: found.index, name: found.groups?.name ?? '' }))

/**
 * The same code with each builder stamped, or `undefined` when nothing changed. Never adds a line. A builder takes the
 * `Html.component` defined before it in its file (else the file's first); a file that defines none takes `owner`.
 */
const stamp = (options: { readonly code: string; readonly file: string; readonly owner?: string | undefined }): string | undefined => {
  const code = options.code
  if (!code.includes('h.')) return undefined
  const components = componentsIn(code)
  const nameAt = (offset: number) => components.findLast(entry => entry.at < offset)?.name ?? components[0]?.name ?? options.owner
  const text = textMask(code)
  let out = ''
  let last = 0
  let line = 1
  let counted = 0
  for (const found of code.matchAll(builder)) {
    const tag = found.groups?.tag ?? ''
    if (!elementTags.has(tag) || text[found.index] === 1) continue
    for (let index = counted; index < found.index; index++) if (code.charCodeAt(index) === 10) line++
    counted = found.index
    const end = found.index + found[0].length
    const name = nameAt(found.index)
    out += `${code.slice(last, end)}.attr(${quoted(UiSource.sourceAttribute)}, ${quoted(`${options.file}:${line}`)})`
    if (name !== undefined) out += `.attr(${quoted(UiSource.componentAttribute)}, ${quoted(name)})`
    last = end
  }
  return last === 0 ? undefined : out + code.slice(last)
}

/**
 * The Vite plugin: TypeScript sources of the repository, never a dependency, before types are stripped. Effect UI's
 * host hook that sees each DOM node with its instance (`Host.made`) is internal, so a view file learns its component
 * from the import graph instead: the dev server transforms a component file before the browser asks for the view files
 * it imports, and each of those (and what they import in turn) is drawn for that component. A view two components
 * import keeps the first; one no component imported names none.
 */
const transformer = (options: { readonly root: string }) => {
  const owners = new Map<string, string>()
  const claim = (options: { readonly code: string; readonly file: string; readonly owner: string }) => {
    for (const found of options.code.matchAll(relativeImport)) {
      // A Vite id is `/home/…` on macOS and Linux and `C:/…` on Windows: both as a `file:` URL, both read back as an id.
      const target = FileUrls.toPath(new URL(found.groups?.spec ?? '', `file://${options.file.startsWith('/') ? '' : '/'}${options.file}`).href)
      if (!owners.has(target)) owners.set(target, options.owner)
    }
  }
  return (code: string, id: string): { readonly code: string; readonly map: null } | null => {
    const file = id.split('?')[0] ?? id
    if (!file.endsWith('.ts') || file.includes('/node_modules/') || !file.startsWith(options.root)) return null
    const own = componentsIn(code)
    const owner = own.length === 1 ? own[0]?.name : own.length === 0 ? owners.get(file) : undefined
    if (owner !== undefined) claim({ code, file, owner })
    const stamped = stamp({ code, file: file.slice(options.root.length), owner })
    // Columns move on a stamped line, lines never do: the identity map keeps stack traces and breakpoints on their line.
    return stamped === undefined ? null : { code: stamped, map: null }
  }
}

const plugin = (options: { readonly root: string }): Plugin => {
  const transform = transformer(options)
  return { name: 'notrecode:ui-sources', apply: 'serve', enforce: 'pre', transform: (code, id) => transform(code, id) }
}

export const UiSourceStamp = { stamp, transformer, plugin } as const
