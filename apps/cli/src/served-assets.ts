/** What the setup server serves, whether it is the setup app or the docs profile builder beside a checkout. */

const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
  ['.xml', 'application/xml; charset=utf-8'],
])

export const servedContentType = (file: string) => contentTypes.get(file.slice(file.lastIndexOf('.'))) ?? 'application/octet-stream'

/** The file a URL asks for (`/catalog/goals/` → `/catalog/goals/index.html`), or `undefined` when it leaves the directory. */
export const servedFile = (url: string): string | undefined => {
  let decoded: string
  try {
    decoded = decodeURIComponent(url.split('?')[0] ?? '')
  } catch {
    return undefined
  }
  const segments = decoded.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.includes('..')) return undefined
  const last = segments.at(-1) ?? ''
  return last.includes('.') ? `/${segments.join('/')}` : `/${[...segments, 'index.html'].join('/')}`
}
