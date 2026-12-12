import type { IsolationGrant } from '@notrecode/plugin-host'
import type { PluginManifest } from '@notrecode/runtime'

type Manifest = Omit<PluginManifest, 'id'>

const sorted = (tokens: Iterable<string>) => [...new Set(tokens)].sort()

/** The grant tokens a manifest's `capabilities.access` asks for, sorted. `trusted` is never requested: only the user adds it. */
const requestedOf = (manifest: Manifest): ReadonlyArray<string> => {
  const access = manifest.capabilities?.access
  if (access === undefined) return []
  return sorted([
    ...(access.fs?.read ?? []).map(path => `fs.read:${path}`),
    ...(access.fs?.write ?? []).map(path => `fs.write:${path}`),
    ...(access.process === true ? ['process'] : []),
    ...(access.net === true ? ['net'] : []),
    ...(access.secrets ?? []).map(alias => `secret:${alias}`),
    ...(access.operations ?? []).map(operation => `operation:${operation}`),
  ])
}

const missingOf = (requested: ReadonlyArray<string>, granted: ReadonlyArray<string>) => requested.filter(token => !granted.includes(token))

const merge = (...grants: ReadonlyArray<ReadonlyArray<string> | undefined>) => sorted(grants.flatMap(each => each ?? []))

const isTrusted = (granted: ReadonlyArray<string> | undefined) => (granted ?? []).includes('trusted')

/** `in-process`: built-ins, plugin files in trusted sources and installed plugins granted `trusted`; everything else is `isolated`. */
const tierOf = (options: { readonly kind: 'builtin' | 'installed' | 'hot'; readonly granted: ReadonlyArray<string> | undefined }) =>
  options.kind !== 'installed' || isTrusted(options.granted) ? ('in-process' as const) : ('isolated' as const)

const valueOf = (token: string, prefix: string) => (token.startsWith(prefix) ? [token.slice(prefix.length)] : [])

/** `$data` is the plugin's own data directory; every other path is taken as written (absolute). */
const resolvePath = (raw: string, dataDirectory: string) =>
  raw === '$data' ? dataDirectory : raw.startsWith('$data/') ? `${dataDirectory}/${raw.slice('$data/'.length)}` : raw

/** What the plugin host enforces for an isolated plugin, from the tokens the user granted. A writable path is readable too. */
const isolationGrantOf = (options: { readonly granted: ReadonlyArray<string>; readonly dataDirectory: string }): IsolationGrant => {
  const paths = (prefix: string) => options.granted.flatMap(token => valueOf(token, prefix)).map(raw => resolvePath(raw, options.dataDirectory))
  const write = paths('fs.write:')
  return {
    read: sorted([...paths('fs.read:'), ...write]),
    write,
    childProcess: options.granted.includes('process'),
    net: options.granted.includes('net'),
    secrets: options.granted.flatMap(token => valueOf(token, 'secret:')),
    operations: options.granted.flatMap(token => valueOf(token, 'operation:')),
  }
}

/** Does any granted path live in the plugin's data directory (so it must exist before the child starts)? */
const usesData = (granted: ReadonlyArray<string>) => granted.some(token => /^fs\.(?:read|write):\$data(?:\/|$)/.test(token))

/**
 * Operation ids a plugin may call beyond the ones it serves: what its manifest's `capabilities.access.operations` asks for
 * when it runs in-process, plus the `operation:` tokens the user granted (an isolated plugin has only those).
 */
const callsOf = (options: { readonly tier: 'in-process' | 'isolated'; readonly declared: ReadonlyArray<string>; readonly granted: ReadonlyArray<string> }) =>
  sorted([...(options.tier === 'in-process' ? options.declared : []), ...options.granted.flatMap(token => valueOf(token, 'operation:'))])

/** Permission tokens: what a manifest requests, what a user granted, and what the plugin host enforces from them. */
export class Grants {
  static readonly requestedOf = requestedOf
  static readonly missingOf = missingOf
  static readonly merge = merge
  static readonly isTrusted = isTrusted
  static readonly tierOf = tierOf
  static readonly callsOf = callsOf
  static readonly isolationGrantOf = isolationGrantOf
  static readonly usesData = usesData
}
