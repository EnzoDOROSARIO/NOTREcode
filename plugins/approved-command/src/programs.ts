/**
 * Where the programs and the files are. Not settings: a person sets machines, never paths. Tests hand the whole set in
 * through the plugin's internal option, so nothing here reads `process`, a home folder or the environment by itself.
 */

export interface ApprovedCommandPrograms {
  /** Absolute path of the ssh client: a bare name is refused, PATH lookups are not trusted for what dials a machine. */
  readonly ssh: string
  /** The shell `mac/build.sh` runs under. */
  readonly sh: string
  /** SHA-256 of a file, in `sha256sum -c`'s format: `['/usr/bin/shasum', '-a', '256']` on a Mac, `sha256sum` elsewhere. */
  readonly hash: ReadonlyArray<string>
  /** `darwin`, `linux`, … of this server: only a Mac can ask for the fingerprint. */
  readonly platform: string
  /** `arm64`, `x64`, … of this server. */
  readonly arch: string
  /** This plugin's own data folder: the built window, the built helper and the approver public key. */
  readonly data: string
  /** Where the approval window keeps its own files (`key.blob`, `machines.json`). */
  readonly support: string
  /** This plugin's folder, holding `mac/`, `native/` and `install/`: what `prepare` builds and copies. */
  readonly sources: string
  /** The Go toolchain found on `PATH`, or null. */
  readonly go: string | null
  /** The Nix program found on `PATH`, or null: the second way to get Go. */
  readonly nix: string | null
  /** How long ssh may take to reach a machine. Default 10. */
  readonly connectSeconds: number
  /** How long one exchange may last, the person's fingerprint included. Default 300 000. */
  readonly exchangeMs: number
}

/** Both macOS and Linux join with `/`, and every path here is one of those. */
const join = (...parts: ReadonlyArray<string>) => parts.map(part => part.replace(/\/+$/u, '')).join('/')

export const pathsOf = (programs: ApprovedCommandPrograms) => ({
  /** This plugin's own folder: the window, the helper, the key it copies and the socket unit it renders. */
  data: programs.data,
  /** The approval window the Mac runs. */
  window: join(programs.data, 'approve-command'),
  /** The Linux helper before it is copied to a machine. */
  helper: join(programs.data, 'notrecode-approved-command'),
  /** The approver public key `prepare` copies to a machine, PKIX DER in base64. */
  approverKey: join(programs.data, 'approver.pub'),
  /** The code a person compares with the installer's `approver-key` line, as `create-key` printed it. */
  approverCode: join(programs.data, 'approver.code'),
  /** The approver key the window signs with: its presence is what "a key exists" means. */
  keyBlob: join(programs.support, 'key.blob'),
  /** The window's `mac/build.sh` and the Swift files beside it. */
  macSources: join(programs.sources, 'mac'),
  /** The helper's Go sources and the two systemd units. */
  nativeSources: join(programs.sources, 'native'),
  /** `install.sh` and `remove.sh`. */
  installSources: join(programs.sources, 'install'),
})

export type ProgramPaths = ReturnType<typeof pathsOf>

/** The folder `prepare` copies the files into on the machine: private to the user, one per attempt. */
export const remoteFolderName = 'notrecode-approved-command-install'

/** What one machine's helper is installed as, on that machine. */
export const remoteHelper = '/usr/local/libexec/notrecode-approved-command'
const remoteRemove = '/usr/local/libexec/notrecode-approved-command-remove'

/** The one command that removes the helper on a machine, which `approved-command.remove` answers. */
export const remoteRemoveCommand = `sudo ${remoteRemove}`
