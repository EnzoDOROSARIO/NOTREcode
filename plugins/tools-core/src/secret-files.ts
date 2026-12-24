/**
 * The suffixes of an `.env` file that hold key names instead of values, so a template is not a secret and a project can
 * keep shipping `copy: ['.env.example']` (or a `.worktreeinclude` naming it) unchanged.
 */
const envTemplates: ReadonlySet<string> = new Set(['example', 'sample', 'template', 'dist', 'defaults'])

/**
 * File names that are a credential, not a setting: a copy rule matching one needs the recipe's `allowSecrets`. Compared
 * lowercased, so `.ENV` and `.Aws/Credentials` are the same file as `.env` and `.aws/credentials`.
 */
const secretNames: ReadonlySet<string> = new Set([
  '.dev.vars',
  '.env',
  '.envrc',
  '.git-credentials',
  '.htpasswd',
  '.netrc',
  '.npmrc',
  '.pgpass',
  '.pypirc',
  'application_default_credentials.json',
  'credentials',
  'credentials.json',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
  'kubeconfig',
])

/** Extensions of private keys and keystores, matched on the file name so a glob cannot widen around them. */
const secretExtensions: ReadonlyArray<string> = ['.jks', '.key', '.keystore', '.p12', '.pem', '.pfx', '.ppk']

/**
 * Whether a copy match holds a value a workspace should not get by default: an `.env` with values in it, a private key,
 * a credential store. Withheld rather than refused, because refusing would break every project whose
 * `.worktreeinclude` names `.env`; `allowSecrets: true` is the one way past it.
 */
export const isSecretFile = (file: string): boolean => {
  const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase()
  // A template holds key names rather than values, so `.env.example` and `.dev.vars.example` stay copyable. Checked
  // first, because every other `.env` and `.dev.vars` file below is withheld.
  const isTemplate = (prefix: string) => name.startsWith(prefix) && envTemplates.has(name.slice(prefix.length))
  if (isTemplate('.env.') || isTemplate('.dev.vars.')) return false
  if (secretNames.has(name)) return true
  // An `.env` that is not a template, whatever its case, and the same file named for a stage (`prod.env`).
  if (name.startsWith('.env') || name.endsWith('.env')) return true
  return secretExtensions.some(extension => name.endsWith(extension))
}

/** What a notrecode home names a file that holds a token: the shared server's, a provider CLI's login, a shell's environment. */
const homeSecretNames: ReadonlySet<string> = new Set(['auth.json', 'claude-env.sh', 'token'])

/**
 * Whether a scratch folder's file belongs to what a notrecode home keeps closed: its server's password and key, its
 * stored secrets, its databases (identity keys live in one) and its tokens. `segments` is the path below the scratch
 * folder; agents run whole test homes there.
 */
export const isHomeSecret = (segments: ReadonlyArray<string>): boolean => {
  const lower = segments.map(segment => segment.toLowerCase())
  const name = lower.at(-1) ?? ''
  if (lower.includes('secrets') || name.startsWith('served.json') || homeSecretNames.has(name)) return true
  if (name === 'key' && lower.at(-2) === 'servers') return true
  return /\.(?:sqlite3?|db3?)(?:-(?:wal|shm|journal))?$/u.test(name)
}
