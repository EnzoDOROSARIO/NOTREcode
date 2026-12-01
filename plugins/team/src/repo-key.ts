/** One git remote as `jj git remote list` or `git remote -v` prints it. */
export interface Remote {
  readonly name: string
  readonly url: string
}

/**
 * The hosts whose repository paths are case-insensitive: `Astahmer/Dshfiles` and `astahmer/dshfiles` are one repository
 * there. Any other host (a self-hosted gitea, a bare ssh box) may serve two paths differing only by case.
 */
const caseFoldingHosts: ReadonlySet<string> = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/** The port a scheme dials when the remote does not name one: an explicit default port is not part of the identity. */
const defaultPorts = new Map<string, string>([
  ['ssh', '22'],
  ['git+ssh', '22'],
  ['https', '443'],
  ['http', '80'],
  ['git', '9418'],
])

const schemePattern = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//u
/** scp-style `user@host:path` (or `host:path`): the authority before `:` holds no `/`. */
const scpPattern = /^(?<authority>[^/:]+):(?<path>.*)$/u

const withoutUser = (authority: string) => authority.replace(/^[^@/]*@/u, '')
/** `host:22` becomes `host` when `22` is the port the scheme already dials; a custom port stays. */
const withoutDefaultPort = (host: string, scheme: string): string => {
  const defaultPort = defaultPorts.get(scheme)
  if (defaultPort === undefined) return host
  return host.endsWith(`:${defaultPort}`) ? host.slice(0, -defaultPort.length - 1) : host
}
const withoutTrailingSlashes = (path: string) => path.replace(/^\/+/u, '').replace(/\/+$/u, '')
const withoutDotGit = (path: string) => (path.endsWith('.git') ? path.slice(0, -'.git'.length) : path)

const splitRemote = (remote: string): { readonly host: string; readonly path: string } | undefined => {
  const scheme = schemePattern.exec(remote)
  if (scheme !== null) {
    const rest = remote.slice(scheme[0].length)
    const slash = rest.indexOf('/')
    if (slash < 0) return undefined
    const host = withoutDefaultPort(withoutUser(rest.slice(0, slash)), (scheme[1] ?? '').toLowerCase())
    return { host, path: rest.slice(slash + 1) }
  }
  const scp = scpPattern.exec(remote)
  if (scp?.groups === undefined) return undefined
  return { host: withoutUser(scp.groups.authority ?? ''), path: scp.groups.path ?? '' }
}

/** What `jj git remote list` and `git remote -v` print, as remote entries: the two spellings of the same list. */
export class Remotes {
  /** `jj git remote list`: one `name url` line per remote, in the order jj lists them. */
  static readonly jj = (output: string): ReadonlyArray<Remote> =>
    output.split('\n').flatMap(line => {
      const [name, url] = line.trim().split(/\s+/u)
      return name === undefined || url === undefined || name.length === 0 ? [] : [{ name, url }]
    })

  /** `git remote -v`: `name url (fetch)` and `name url (push)` lines, one entry per name. */
  static readonly git = (output: string): ReadonlyArray<Remote> => {
    const byName = new Map<string, Remote>()
    for (const line of output.split('\n')) {
      const [name, url] = line.trim().split(/\s+/u)
      if (name === undefined || url === undefined || name.length === 0) continue
      if (!byName.has(name)) byName.set(name, { name, url })
    }
    return [...byName.values()]
  }
}

/**
 * One repository identity teammates share, from any form git accepts for its remote: `git@github.com:Astahmer/dshfiles.git`,
 * `https://github.com/astahmer/dshfiles` and `ssh://git@github.com/astahmer/dshfiles.git` all give
 * `github.com/astahmer/dshfiles`. `undefined` means "not a repository other installations can share": a local path, a
 * `file://` url, or a remote without a repository path.
 */
export const repoKey = (url: string): string | undefined => {
  const remote = url.trim()
  if (remote.length === 0) return undefined
  if (/^file:\/\//iu.test(remote)) return undefined
  const parts = splitRemote(remote)
  if (parts === undefined) return undefined
  const host = parts.host.toLowerCase()
  if (host.length === 0) return undefined
  const path = withoutDotGit(withoutTrailingSlashes(parts.path))
  if (path.length === 0) return undefined
  return `${host}/${caseFoldingHosts.has(host) ? path.toLowerCase() : path}`
}

/** The remote a project's identity comes from: `origin`, else `upstream`, else the first one listed. */
export const pickRemote = (remotes: ReadonlyArray<Remote>): Remote | undefined =>
  remotes.find(remote => remote.name === 'origin') ?? remotes.find(remote => remote.name === 'upstream') ?? remotes[0]
