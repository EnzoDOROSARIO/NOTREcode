import { type HostShape, testOwnerVariable } from '@notrecode/host'
import { Effect } from 'effect'

/**
 * What a program needs to start and to print, and nothing that can hold a key. Names that are allowed, not names that are
 * removed: a new provider's key stays out without an edit here. Proxy addresses are not in it, as they can hold a password.
 */
const kept: ReadonlySet<string> = new Set([
  'PATH',
  'TMPDIR',
  'LANG',
  'TZ',
  'USER',
  'LOGNAME',
  'SHELL',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  // Windows starts no program without these.
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'TEMP',
  'TMP',
  // Set by a test run alone, so a server it started ends with it.
  testOwnerVariable,
])

/** The variables of the server that a run and its command checks get: the short list, and the names `evals.environment` adds. */
export const runEnvironment = (host: HostShape, names: ReadonlyArray<string>) =>
  Effect.map(host.env, all =>
    Object.fromEntries(
      Object.entries(all).filter(([name]) => {
        const upper = name.toUpperCase()
        return kept.has(upper) || upper.startsWith('LC_') || names.includes(name)
      }),
    ),
  )
export type RunEnvironment = ReturnType<typeof runEnvironment>
