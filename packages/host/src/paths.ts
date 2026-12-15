/**
 * The path a `file:` URL names, without `node:url` and without knowing the platform: a URL's pathname is
 * `/C:/Users/…` for a Windows drive, which no file API reads, so the drive keeps no leading slash (`C:/Users/…`, a path
 * every Windows API accepts); `file://server/share/…` is the UNC path `//server/share/…`; anything else is the decoded
 * POSIX path. `new URL(…).pathname` alone is right on macOS and Linux only.
 */
const toPath = (url: string | URL): string => {
  const parsed = typeof url === 'string' ? new URL(url) : url
  if (parsed.protocol !== 'file:') throw new TypeError(`not a file URL: ${parsed.href}`)
  const pathname = decodeURIComponent(parsed.pathname)
  if (parsed.hostname !== '' && parsed.hostname !== 'localhost') return `//${parsed.hostname}${pathname}`
  return /^\/[A-Za-z]:(?:\/|$)/u.test(pathname) ? pathname.slice(1) : pathname
}

/** The same, `undefined` for a string that is not a `file:` URL (an LSP `untitled:` document, a malformed URI). */
const toPathOption = (url: string): string | undefined => {
  if (!url.startsWith('file:')) return undefined
  try {
    return toPath(url)
  } catch {
    return undefined
  }
}

/** Reading the path out of a `file:` URL the way every platform's file APIs expect it. */
export class FileUrls {
  static readonly toPath = toPath
  static readonly toPathOption = toPathOption
}

/**
 * Whether `path` is absolute on macOS, Linux or Windows: `/…`, `\…` (a UNC path or the current drive's root) or a drive
 * letter (`C:\…`, `C:/…`, and the drive-relative `C:…`, which is never relative to a workspace either). A check written
 * as `startsWith('/')` calls a Windows path relative, so it refuses a real folder there or, worse, lets `C:\…` through a
 * "stays inside the workspace" test that only looked for a leading slash and `..`. Pure, so a Schema filter or a contract
 * can use it on any host, whatever platform wrote the path.
 */
const isAbsolute = (path: string): boolean => /^(?:[\\/]|[A-Za-z]:)/u.test(path)

/**
 * Whether a path or a `file:` URL lies inside a Bun-compiled binary's embedded files: `/$bunfs/root/…` on macOS and
 * Linux, `B:\~BUN\root\…` on Windows (its `argv[1]` reads `B:/~BUN/root/…` and its `import.meta.url`
 * `file:///B:/%7EBUN/root/…`). Such a process has no script to pass to a child: it re-enters its own executable
 * (`notre __supervisor`, `notre __keeper`).
 */
const isInsideBinary = (pathOrUrl: string): boolean => /[\\/](?:\$|%24)bunfs[\\/]|[\\/](?:~|%7E)BUN[\\/]/iu.test(pathOrUrl)

/** Paths that are written on one platform and read on any. */
export class PortablePaths {
  static readonly isAbsolute = isAbsolute
  static readonly isInsideBinary = isInsideBinary
}
