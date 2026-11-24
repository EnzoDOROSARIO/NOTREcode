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

const sandboxExec = '/usr/bin/sandbox-exec'
const unshareCandidates = ['/usr/bin/unshare', '/bin/unshare', '/run/current-system/sw/bin/unshare']

const confinement = (value: Confinement): Confinement => value

const exists = (path: string) => Effect.flatMap(FileSystem.FileSystem, fs => fs.exists(path).pipe(Effect.orElseSucceed(() => false)))

/**
 * The command prefix confining a stdio plugin to its grant on this platform. macOS: `sandbox-exec` with a profile that
 * denies the network, writes and forks the grant does not list. Linux: `unshare --net` takes the network only; writes and
 * forks stay unenforced there. Nowhere else: nothing is enforced, and the caller decides whether that may run.
 */
export const confinementFor = Effect.fn('language-host confinement')(function* (options: { readonly platform: string; readonly grant: LanguageGrant }) {
  const all = ['net', 'write', 'process'] as const
  const wanted = all.filter(each => (each === 'net' ? !options.grant.net : each === 'process' ? !options.grant.childProcess : true))
  if (options.platform === 'darwin' && (yield* exists(sandboxExec)))
    return confinement({ prefix: [sandboxExec, '-p', seatbeltProfile(options.grant)], enforced: wanted, unenforced: [] })
  if (options.platform === 'linux' && !options.grant.net)
    for (const binary of unshareCandidates)
      if (yield* exists(binary))
        return confinement({ prefix: [binary, '--user', '--map-root-user', '--net'], enforced: ['net'], unenforced: wanted.filter(each => each !== 'net') })
  return confinement({ prefix: [], enforced: [], unenforced: wanted })
})
