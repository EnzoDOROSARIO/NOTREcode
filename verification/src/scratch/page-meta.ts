/** The page a remote capture opens: the two meta tags the web app reads its transport from, and how to add them. */

export interface PageConnection {
  readonly wsUrl: string
  /** The token alone; callers keep it out of every message and file. */
  readonly token: string
  /** The remote server's `http(s)://` address, for the `notrecode-server` meta. */
  readonly serverUrl: string
}

const metaContent = (html: string, name: string): string | undefined =>
  new RegExp(`<meta[^>]*\\bname=["']${name}["'][^>]*\\bcontent=["']([^"']*)["']`, 'iu').exec(html)?.[1] ??
  new RegExp(`<meta[^>]*\\bcontent=["']([^"']*)["'][^>]*\\bname=["']${name}["']`, 'iu').exec(html)?.[1]

const readConnectionMeta = (html: string) => ({ wsUrl: metaContent(html, 'notrecode-ws'), token: metaContent(html, 'notrecode-token') })

const hasConnectionMeta = (html: string) => {
  const connection = readConnectionMeta(html)
  return connection.wsUrl !== undefined && connection.token !== undefined
}

const escapeAttribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

/**
 * The page's HTML with the transport meta tags added, for a served app that has none (a built page behind a proxy, or a
 * page whose transport is the remote installation). A page that already declares both is returned unchanged: its own
 * connection wins.
 */
const injectConnectionMeta = (html: string, connection: PageConnection): string => {
  if (hasConnectionMeta(html)) return html
  const close = html.toLowerCase().lastIndexOf('</head>')
  if (close === -1) return html
  const tags = [
    { name: 'notrecode-ws', content: connection.wsUrl },
    { name: 'notrecode-server', content: connection.serverUrl },
    { name: 'notrecode-token', content: connection.token },
  ]
    .map(tag => `<meta name="${tag.name}" content="${escapeAttribute(tag.content)}">`)
    .join('\n    ')
  return `${html.slice(0, close)}    ${tags}\n  ${html.slice(close)}`
}

/** The connection meta tags a served page declares, and the one place that adds them. */
export class PageMeta {
  static readonly readConnectionMeta = readConnectionMeta

  static readonly hasConnectionMeta = hasConnectionMeta

  static readonly injectConnectionMeta = injectConnectionMeta
}
