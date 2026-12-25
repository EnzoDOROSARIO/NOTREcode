import { Effect, Result } from 'effect'

/**
 * The pictures and styles a page keeps in its own folder. Its frame has no network, so they are read here and written
 * into its text before the frame gets it: the page names files, and only those in its folder or below are ever asked for.
 * Anything else it would load stays refused by the frame's policy, and is counted, so the tab can say what is missing.
 */

/** One file the page asked for and did not get: its path or address as the page names it, and why. */
export interface MissingFile {
  readonly kind: 'picture' | 'style' | 'other'
  readonly path: string
  readonly reason: string
}

/** Each answers with the file, or fails with why it is not shown, in one line. */
export interface Readers {
  /** A picture as a `data:` address, by its path below the page's folder. */
  readonly picture: (relative: string) => Effect.Effect<string, string>
  readonly style: (relative: string) => Effect.Effect<string, string>
}

/** A page naming more files than this gets the first ones; the rest count as missing. */
const mostFiles = 200

const carried = /^(?:data:|blob:|#|about:)/iu

/** The path below the page's folder that `address` (in a file of the folder `from`) names, or `undefined` when it leads elsewhere. */
const besidePath = (address: string, from = ''): string | undefined => {
  const plain = address.trim().replace(/[?#].*$/su, '')
  if (plain === '' || /^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(plain)) return undefined
  let decoded: string
  try {
    decoded = decodeURIComponent(plain)
  } catch {
    return undefined
  }
  if (/[\\\0]/u.test(decoded)) return undefined
  const segments: string[] = []
  for (const segment of `${from}${decoded}`.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.pop() === undefined) return undefined
    } else if (segment.startsWith('.')) return undefined
    else segments.push(segment)
  }
  return segments.length === 0 ? undefined : segments.join('/')
}

/** Why an address that names nothing below the page's folder is not read. */
const elsewhere = (address: string) =>
  /^(?:https?:)?\/\//iu.test(address.trim()) ? 'It is on the network, which this page cannot reach.' : 'It is outside the folder of this page.'

const parse = (source: string) => new DOMParser().parseFromString(source, 'text/html')
const all = (page: Document, selector: string) => [...page.querySelectorAll(selector)].filter(element => element.closest('noscript') === null)

const pictureAddresses = [
  ['img[src], input[type="image"][src]', 'src'],
  ['video[poster]', 'poster'],
  ['image[href]', 'href'],
] as const
const otherFiles = 'script[src], iframe[src], video[src], audio[src], video source[src], audio source[src], embed[src], object[data]'
const styleLinks = (page: Document) => all(page, 'link[rel~="stylesheet" i][href]')

/** Each candidate of a `srcset`: its address, and the size after it. */
const candidates = (srcset: string) =>
  [...srcset.matchAll(/([^\s,]\S*[^\s,]|[^\s,])(\s+[\d.]+[wx])?\s*(?:,|$)/gu)].map(([, address = '', size = '']) => ({ address, size }))

/** Whether the page names any file it does not carry itself. */
const namesFiles = (source: string) => {
  const page = parse(source)
  return (
    all(page, `${pictureAddresses.map(([selector]) => selector).join(', ')}, [srcset], ${otherFiles}`).length > 0 ||
    styleLinks(page).length > 0 ||
    all(page, 'style, [style]').some(element => /url\(|@import/iu.test(element.textContent + (element.getAttribute('style') ?? '')))
  )
}

type Kind = 'picture' | 'style'

/** What each file asked for came to, by kind and address: its content, or why it could not be had. */
type Files = ReadonlyMap<string, Result.Result<string, string>>

const keyOf = (kind: Kind, relative: string) => `${kind} ${relative}`

/** Writes the files at hand into the page, and names those it still wants and those it cannot have. */
const write = (page: Document, files: Files) => {
  const missing = new Map<string, MissingFile>()
  const miss = (kind: MissingFile['kind'], path: string, reason: string) => {
    missing.set(`${kind} ${path}`, { kind, path, reason })
  }
  const wanted = new Map<string, { readonly kind: Kind; readonly relative: string }>()

  const find = (kind: Kind, address: string, from = '') => {
    const relative = besidePath(address, from)
    if (relative === undefined) {
      miss(kind, address, elsewhere(address))
      return undefined
    }
    const key = keyOf(kind, relative)
    const found = files.get(key)
    if (found === undefined) wanted.set(key, { kind, relative })
    else if (Result.isFailure(found)) miss(kind, relative, found.failure)
    else return found.success
    return undefined
  }

  /** A style with its own pictures in it. Its fonts and imports are not read. */
  const styled = (css: string, from = '') =>
    css
      .replaceAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?[^;]*;?/giu, (_, address: string) => {
        miss('style', besidePath(address, from) ?? address, 'A style file that another style imports is not loaded.')
        return ''
      })
      .replaceAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]*))\s*\)/giu, (whole: string, double?: string, single?: string, bare?: string) => {
        const address = double ?? single ?? bare ?? ''
        if (address === '' || carried.test(address)) return whole
        if (/\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/iu.test(address)) {
          miss('other', besidePath(address, from) ?? address, 'Fonts are not loaded.')
          return whole
        }
        const found = find('picture', address, from)
        return found === undefined ? whole : `url("${found}")`
      })

  for (const [selector, attribute] of pictureAddresses)
    for (const element of all(page, selector)) {
      const address = element.getAttribute(attribute) ?? ''
      const found = address === '' || carried.test(address) ? undefined : find('picture', address)
      if (found !== undefined) element.setAttribute(attribute, found)
    }
  for (const element of all(page, '[srcset]')) {
    const srcset = element.getAttribute('srcset') ?? ''
    if (srcset.includes('data:')) continue
    const kept = candidates(srcset).flatMap(({ address, size }) => {
      const found = find('picture', address)
      return found === undefined ? [] : [`${found}${size}`]
    })
    // With no candidate left the browser falls back to `src`.
    if (kept.length === 0) element.removeAttribute('srcset')
    else element.setAttribute('srcset', kept.join(', '))
  }
  for (const element of all(page, 'style')) element.textContent = styled(element.textContent)
  for (const element of all(page, '[style]')) element.setAttribute('style', styled(element.getAttribute('style') ?? ''))
  for (const link of styleLinks(page)) {
    const address = link.getAttribute('href') ?? ''
    const css = carried.test(address) ? undefined : find('style', address)
    if (css === undefined) continue
    const relative = besidePath(address) ?? ''
    const style = page.createElement('style')
    const media = link.getAttribute('media')
    if (media !== null) style.setAttribute('media', media)
    // The text is written as HTML again, where this would end the element early.
    style.textContent = styled(css, relative.slice(0, relative.lastIndexOf('/') + 1)).replaceAll(/<\/style/giu, String.raw`<\/style`)
    link.replaceWith(style)
  }
  for (const element of all(page, otherFiles)) {
    const address = element.getAttribute('src') ?? element.getAttribute('data') ?? ''
    if (address === '' || carried.test(address)) continue
    miss(
      'other',
      besidePath(address) ?? address,
      element.matches('script') ? 'Only scripts written in the page itself run.' : 'Only pictures and styles are loaded.',
    )
  }

  return { wanted: [...wanted], missing: [...missing.values()] }
}

interface Gathered {
  readonly source: string
  readonly missing: ReadonlyArray<MissingFile>
}

/** Reads what the page wants, then what its style files want, each file once and several at a time. */
const gather: (source: string, readers: Readers, files?: Files) => Effect.Effect<Gathered> = Effect.fn('page gather files')(function* (
  source: string,
  readers: Readers,
  files: Files = new Map(),
) {
  const page = parse(source)
  const { wanted, missing } = write(page, files)
  if (wanted.length === 0) return { source: `${page.doctype === null ? '' : '<!doctype html>'}${page.documentElement.outerHTML}`, missing }
  const read = yield* Effect.forEach(
    wanted,
    ([key, { kind, relative }], index) =>
      files.size + index < mostFiles
        ? Effect.map(Effect.result(readers[kind](relative)), found => [key, found] as const)
        : Effect.succeed([key, Result.fail(`A page shows at most ${mostFiles} files.`)] as const),
    { concurrency: 6 },
  )

  return yield* gather(source, readers, new Map([...files, ...read]))
})

/** "3 pictures could not be loaded", "4 files …" once one of them is no picture, or '' when nothing is missing. */
const missingLine = (missing: ReadonlyArray<MissingFile>) => {
  if (missing.length === 0) return ''
  const word = missing.every(file => file.kind === 'picture') ? 'picture' : 'file'
  return `${missing.length} ${word}${missing.length === 1 ? '' : 's'} could not be loaded`
}

export class FilesBeside {
  static readonly path = besidePath
  static readonly named = namesFiles
  static readonly gather = (source: string, readers: Readers) => gather(source, readers)
  static readonly missingLine = missingLine
}
