/** The vault CLIs this plugin knows, by their backend id. */
export type VaultId = 'secret-cli' | 'op' | 'bw' | 'pass' | 'doppler'

/** The binary and arguments that answer one question: the version of the program, or whether it is unlocked. */
interface VaultInvocation {
  readonly binary: string
  readonly args: ReadonlyArray<string>
}

/**
 * One vault program, as data: how to find it, how to ask whether it is usable, how to read one alias, and the exact
 * command that fixes each state. The value only ever arrives on stdout: no argv here carries one, and a vault is never
 * written through this plugin (v1 is read-only; the vault keeps owning the value).
 */
export interface VaultDefinition {
  readonly id: VaultId
  readonly label: string
  /** The name to find on PATH; Windows also looks for `<binary>.exe`. */
  readonly binary: string
  /** Between the OS keyring (10) and the plain file (90). */
  readonly order: number
  /** Platforms whose probe can say `ready`; elsewhere the row is `unsupported`. */
  readonly platforms: ReadonlyArray<string>
  /** `--version` is read once per plugin generation, so a row says which build answered. */
  readonly versionArgs: ReadonlyArray<string>
  /** The check that answers "unlocked or signed in?", never reading a value. */
  readonly ready: VaultInvocation
  /** How a zero exit reads: `exit` is ready; `bw-status` also needs `"status": "unlocked"` in the JSON. */
  readonly readyExpects?: 'exit' | 'bw-status'
  /** The read command, with `{name}` replaced by the alias's vault item (or `op://` reference). */
  readonly read: ReadonlyArray<string>
  /** `pass` prints metadata after the value: keep its first line. */
  readonly firstLine?: boolean
  /** What to run when the vault reports locked: this exact command, then start `notre serve` from that shell. */
  readonly unlock: string
  /** The exact install command per platform, or the recovery path when the vendor ships no build there. */
  readonly install: Readonly<Record<string, string>>
  /** Why the platform is not supported, when it is not in `platforms`. */
  readonly unsupported?: string
  /** Where the values live, in the user's words; the version is appended once detected. */
  readonly location: string
}

/**
 * The built-in rows, all at order 20: after the OS keyring, before the plain file, and tied rows follow by id. Each
 * `unlock` ends with the same warning: a server started from a shell without the vault's session (`BW_SESSION`, the
 * 1Password app integration, gpg-agent) sees it locked, so `notre serve` must start from the shell where it was unlocked.
 */
export const vaults: ReadonlyArray<VaultDefinition> = [
  {
    id: 'secret-cli',
    label: 'the `secret` CLI',
    binary: 'secret',
    order: 20,
    platforms: ['darwin', 'linux', 'win32'],
    versionArgs: ['--version'],
    ready: { binary: 'secret', args: ['status', '--check'] },
    read: ['get', '{name}'],
    unlock: 'Run `secret unlock` in the shell that starts `notre serve`, then retry.',
    install: {
      darwin: 'Restore the `secret` CLI in your Nix profile (`nixapply`), then retry.',
      linux: 'Restore the `secret` CLI in your Nix profile (`nixapply`), then retry.',
      win32: 'The `secret` CLI has no Windows build: use `op`, `bw` or `doppler`, or let `notre secrets set` write the 0600 file.',
    },
    location: 'the `secret` CLI',
  },
  {
    id: 'op',
    label: '1Password',
    binary: 'op',
    order: 20,
    platforms: ['darwin', 'linux', 'win32'],
    versionArgs: ['--version'],
    ready: { binary: 'op', args: ['whoami'] },
    read: ['read', '{name}'],
    unlock: 'Run `eval $(op signin)` in the shell that starts `notre serve` (or enable the 1Password app integration), then retry.',
    install: {
      darwin: 'Install the 1Password CLI: `brew install 1password-cli`, then retry.',
      linux: 'Install the 1Password CLI for Linux from 1password.com/downloads/linux (then `sudo apt install 1password-cli`), then retry.',
      win32: 'Install the 1Password CLI: `winget install AgileBits.1Password.CLI`, then retry.',
    },
    location: 'the 1Password CLI',
  },
  {
    id: 'bw',
    label: 'Bitwarden',
    binary: 'bw',
    order: 20,
    platforms: ['darwin', 'linux', 'win32'],
    versionArgs: ['--version'],
    ready: { binary: 'bw', args: ['status'] },
    readyExpects: 'bw-status',
    read: ['get', 'password', '{name}'],
    unlock: 'Run `export BW_SESSION=$(bw unlock --raw)` in the shell that starts `notre serve`, then retry.',
    install: {
      darwin: 'Install the Bitwarden CLI: `brew install bitwarden-cli`, then retry.',
      linux: 'Install the Bitwarden CLI: `npm install -g @bitwarden/cli`, then retry.',
      win32: 'Install the Bitwarden CLI: `winget install Bitwarden.CLI`, then retry.',
    },
    location: 'the Bitwarden CLI',
  },
  {
    id: 'pass',
    label: 'pass',
    binary: 'pass',
    order: 20,
    platforms: ['darwin', 'linux'],
    versionArgs: ['--version'],
    ready: { binary: 'gpg-connect-agent', args: ['/bye'] },
    read: ['show', '{name}'],
    firstLine: true,
    unlock: 'Unlock your GPG key with `gpg --card-status` (or start gpg-agent) in the shell that starts `notre serve`, then retry.',
    install: {
      darwin: 'Install pass and GnuPG: `brew install pass gnupg`, then retry.',
      linux: 'Install pass and GnuPG: `sudo apt install pass gnupg`, then retry.',
      win32: 'pass has no Windows build: use `op`, `bw` or `doppler`, or let `notre secrets set` write the 0600 file.',
    },
    unsupported: 'pass has no Windows build: use `op`, `bw` or `doppler`, or let `notre secrets set` write the 0600 file.',
    location: 'the pass store',
  },
  {
    id: 'doppler',
    label: 'Doppler',
    binary: 'doppler',
    order: 20,
    platforms: ['darwin', 'linux', 'win32'],
    versionArgs: ['--version'],
    ready: { binary: 'doppler', args: ['me'] },
    read: ['secrets', 'get', '{name}', '--plain'],
    unlock: 'Run `doppler login` in the shell that starts `notre serve`, then retry.',
    install: {
      darwin: 'Install the Doppler CLI: `brew install dopplerhq/cli/doppler`, then retry.',
      linux: 'Install the Doppler CLI: `(curl -Ls https://cli.doppler.com/install.sh || wget -qO- https://cli.doppler.com/install.sh) | sudo sh`, then retry.',
      win32: 'Install the Doppler CLI: `winget install doppler.doppler`, then retry.',
    },
    location: 'the Doppler CLI',
  },
]
