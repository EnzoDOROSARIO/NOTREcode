import { Effect, FileSystem } from 'effect'
import type { LanguageGrant } from './protocol.ts'

/** What the OS takes away from a stdio plugin, and what this host could not enforce. */
export interface Confinement {
  readonly prefix: ReadonlyArray<string>
  readonly enforced: ReadonlyArray<'net' | 'write' | 'process'>
  readonly unenforced: ReadonlyArray<'net' | 'write' | 'process'>
}

const quote = (path: string) => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

/**
 * A Seatbelt profile for one plugin: everything is allowed except what the grant leaves out — sockets it opens itself,
 * writes outside its granted paths (`/dev` stays writable for its pipes) and forking. Pipes it inherits keep working.
 */
export const seatbeltProfile = (grant: LanguageGrant) =>
  [
    '(version 1)(allow default)',
    grant.net ? '' : '(deny network*)',
    `(deny file-write*)(allow file-write* (subpath "/dev")${grant.write.map(path => ` (subpath ${quote(path)})`).join('')})`,
    grant.childProcess ? '' : '(deny process-fork)',
  ].join('')

/**
 * The command prefix confining a stdio plugin with bubblewrap: the whole disk read-only, each path its grant names bound
 * read-write on top, and no network unless granted. No `--tmpfs /tmp`: a plugin root and a granted path may live there,
 * and a tmpfs would hide them. No `--unshare-pid` either, because the host signals the plugin's pid, and no
 * `--new-session`, because the stdio pipes and the Ctrl-C handling rely on this one.
 */
export const bubblewrapPrefix = (options: { readonly binary: string; readonly grant: LanguageGrant }): ReadonlyArray<string> => [
  options.binary,
  '--ro-bind',
  '/',
  '/',
  '--dev',
  '/dev',
  '--proc',
  '/proc',
  ...options.grant.write.flatMap(path => ['--bind', path, path]),
  ...(options.grant.net ? [] : ['--unshare-net']),
  '--die-with-parent',
  '--',
]

const sandboxExec = '/usr/bin/sandbox-exec'
const bwrapCandidates = ['/usr/bin/bwrap', '/bin/bwrap', '/run/current-system/sw/bin/bwrap']
const unshareCandidates = ['/usr/bin/unshare', '/bin/unshare', '/run/current-system/sw/bin/unshare']

const confinement = (value: Confinement): Confinement => value

const exists = (path: string) => Effect.flatMap(FileSystem.FileSystem, fs => fs.exists(path).pipe(Effect.orElseSucceed(() => false)))

/**
 * The command prefix confining a stdio plugin to its grant on this platform. macOS: `sandbox-exec` with a profile that
 * denies the network, writes and forks the grant does not list. Linux: bubblewrap takes writes outside the grant and,
 * unless granted, the network; forks stay unenforced. Without bwrap, `unshare --net` takes the network only. Nowhere
 * else: nothing is enforced, and the caller decides whether that may run.
 */
export const confinementFor = Effect.fn('language-host confinement')(function* (options: { readonly platform: string; readonly grant: LanguageGrant }) {
  const all = ['net', 'write', 'process'] as const
  const wanted = all.filter(each => (each === 'net' ? !options.grant.net : each === 'process' ? !options.grant.childProcess : true))
  if (options.platform === 'darwin' && (yield* exists(sandboxExec)))
    return confinement({ prefix: [sandboxExec, '-p', seatbeltProfile(options.grant)], enforced: wanted, unenforced: [] })
  if (options.platform === 'linux') {
    for (const binary of bwrapCandidates)
      if (yield* exists(binary))
        return confinement({
          prefix: bubblewrapPrefix({ binary, grant: options.grant }),
          enforced: wanted.filter(each => each !== 'process'),
          unenforced: wanted.filter(each => each === 'process'),
        })
    if (!options.grant.net)
      for (const binary of unshareCandidates)
        if (yield* exists(binary))
          return confinement({ prefix: [binary, '--user', '--map-root-user', '--net'], enforced: ['net'], unenforced: wanted.filter(each => each !== 'net') })
  }

  return confinement({ prefix: [], enforced: [], unenforced: wanted })
})
