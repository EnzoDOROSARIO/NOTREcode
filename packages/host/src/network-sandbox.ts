import { Effect, FileSystem, Option } from 'effect'

/**
 * Seatbelt profile allowing everything but sockets the process opens itself (IP and Unix, DNS included). Pipes it
 * inherits keep working, so a child still talks to its parent over stdio.
 */
export const denyNetworkProfile = '(version 1)(allow default)(deny network*)'

/** Absolute paths only: a PATH lookup could pick a look-alike, and Nix PATH execs stall on some machines. */
const unshareCandidates = ['/usr/bin/unshare', '/bin/unshare', '/run/current-system/sw/bin/unshare']

/**
 * What names the Linux wrapper's binary in a prefix: `unshare`, never its path. A caller that runs children probes it,
 * since it can exist in every candidate directory and still be refused where user namespaces are restricted.
 */
export const unshareName = 'unshare'

const candidatesFor = (platform: string): ReadonlyArray<ReadonlyArray<string>> => {
  if (platform === 'darwin') return [['/usr/bin/sandbox-exec', '-p', denyNetworkProfile]]
  // A new user namespace (so no privilege is needed) with a new network namespace: only a downed loopback inside.
  if (platform === 'linux') return unshareCandidates.map(binary => [binary, '--user', '--map-root-user', '--net'])
  return []
}

/**
 * The command prefix that runs a child with no network on this platform: `sandbox-exec` on macOS, `unshare` on Linux,
 * the first whose binary exists. None on other platforms or when the binary is missing. It is all-or-nothing: neither
 * tool can allow a list of host names (Seatbelt filters by IP and port only, a network namespace has no route out).
 */
export const denyNetworkWrapper = Effect.fn('network-deny wrapper resolve')(function* (platform: string) {
  const fs = yield* FileSystem.FileSystem
  for (const prefix of candidatesFor(platform)) {
    const [binary] = prefix
    if (binary !== undefined && (yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => false)))) return Option.some(prefix)
  }
  return Option.none<ReadonlyArray<string>>()
})
