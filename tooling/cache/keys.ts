/* oxlint-disable antislop/no-export-bag -- one key module: the CLI, the store and the tests share these seven steps, and splitting them would thread a path through every caller. */
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { type Signer, Stores, TrustedKeys } from './store.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { installationHomeOf } from '@notrecode/runtime-contracts/cli-settings'

/**
 * Per-machine signing keys. Each machine generates one Ed25519 seed with `keygen` and keeps it outside the repository
 * (0600, under the local store's directory by default); the public half is listed in the trust file `trusted-keys.json`,
 * which lives outside the repository (see `readTrustedKeys`). A reader in `--trust signed` mode (a gate) accepts an
 * entry only when a listed key signed exactly these bytes, so a leaked upload token or a compromised bucket cannot plant
 * a green, and a signature cannot be moved from one key to another: the signer's name is inside the signed bytes.
 *
 * Enrolment is an edit to that local file, and revocation is removing the key from it: entries signed by a removed key
 * stop counting at once, on this machine, without touching the entries themselves.
 */

/** One machine's key file: the seed is the secret, so the file is written 0600 and never printed. */
export const SignerFile = Schema.Struct({
  version: Schema.Literal(1),
  /** The machine's name as it appears in `trusted-keys.json` and in an entry's `signer` field. */
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u)),
  /** Base64 of the 32-byte Ed25519 seed. A secret: `enroll` prints only the public half. */
  seed: Schema.String.check(Schema.isMinLength(1)),
  publicKey: Schema.String.check(Schema.isMinLength(1)),
})
export type SignerFile = typeof SignerFile.Type

const decodeSignerFile = Schema.decodeUnknownEffect(Schema.fromJsonString(SignerFile))
const encodeSignerFile = Schema.encodeSync(Schema.fromJsonString(SignerFile))

/** Where a machine's key lives unless `NOTRECODE_CACHE_SIGNER_FILE` says otherwise: beside the local result store. */
export const signerFileOf = (input: { readonly home: string; readonly dir: string; readonly path: Path.Path }) =>
  input.path.join(input.dir === '' ? input.path.join(input.home, '.cache/notrecode') : input.dir, 'signer.json')

/** The name a machine uses when it does not pass one: its platform and architecture, which is what a fleet lists. */
export const defaultSignerName = (input: { readonly platform: string; readonly arch: string }) =>
  `${input.platform}-${input.arch}`.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-')

class SignerFileInvalid extends Schema.TaggedError<SignerFileInvalid>()('SignerFileInvalid', {
  file: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

class SignerFileExists extends Schema.TaggedError<SignerFileExists>()('SignerFileExists', {
  file: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The key this machine already holds, or `None` when it has to generate one first. */
export const readSignerFile = Effect.fn('signer file read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file).pipe(Effect.option)
  if (Option.isNone(text)) return Option.none<SignerFile>()
  const decoded = yield* decodeSignerFile(text.value).pipe(
    Effect.mapError(
      error =>
        new SignerFileInvalid({
          file,
          message: `the signing key file does not decode: ${error.message}`,
          hint: `Regenerate it with \`node tooling/cache/main.ts keygen --name <machine> --replace\` and re-enrol the public key; check that no secret value was pasted into a config file.`,
        }),
    ),
  )

  return Option.some(decoded)
})

/**
 * Writes this machine's key 0600 (owner read/write only), through a temporary file and a rename so a crash never leaves
 * half a key at the path. A key already there stays unless `replace` says otherwise: its seed exists nowhere else, and
 * without it no pass this machine signs counts until a commit enrols a new key. A key suspected leaked is replaced, and
 * the old public key is removed from `trusted-keys.json` by a commit.
 */
export const writeSignerFile = Effect.fn('signer file write')(function* (input: {
  readonly file: string
  readonly signer: SignerFile
  readonly replace?: boolean | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(input.file), { recursive: true })
  const temporary = `${input.file}.${WallClock.randomFloat().toString(36).slice(2)}.tmp`
  yield* fs.writeFileString(temporary, `${encodeSignerFile(input.signer)}\n`, { mode: 0o600 })
  if (input.replace === true) yield* fs.rename(temporary, input.file)
  else
    // A link, unlike a rename, fails when the path is taken: two runs at once cannot replace each other's key either.
    yield* fs.link(temporary, input.file).pipe(
      Effect.catchReason('PlatformError', 'AlreadyExists', () =>
        Effect.fail(
          new SignerFileExists({
            file: input.file,
            message: `${input.file} already holds a signing key: nothing was changed`,
            hint: 'Move NOTRECODE_CACHE_SIGNER_FILE to make a key elsewhere. `keygen --replace` destroys this one: passes signed after it count only once the new key is enrolled.',
          }),
        ),
      ),
      Effect.ensuring(Effect.ignore(fs.remove(temporary))),
    )

  return input.file
})

/** A fresh key for this machine: the seed stays here, the public half is what a commit enrols. */
export const generateMachineKey = (input: { readonly name: string }) =>
  Effect.map(
    Stores.generateSigner(),
    generated => ({ version: 1, name: input.name, seed: generated.seed, publicKey: generated.publicKey }) satisfies SignerFile,
  )

/** The signer a store and an upload use, from the key file: no seed ever passed through a command line or a log. */
export const signerOf = (signer: SignerFile): Signer => Stores.signerFromSeed({ name: signer.name, seed: signer.seed })

const trustedKeysFile = 'trusted-keys.json'

/**
 * The machine names and public keys this machine trusts. Local, never committed: the repository holds no machine name.
 * The checkout's `.notrecode/trusted-keys.json` wins when it exists, else `$NOTRECODE_HOME/trusted-keys.json` (the
 * installation home, `~/.notrecode` by default), so one file serves every workspace on the machine.
 */
const trustedKeysFiles = (input: { readonly root: string; readonly env: Readonly<Record<string, string | undefined>>; readonly path: Path.Path }) => {
  const workspace = input.path.join(input.root, '.notrecode', trustedKeysFile)
  const home = installationHomeOf({ env: input.env, path: input.path })
  // The installation's own file is the one a new enrolment writes when neither exists yet.
  const user = home === undefined ? workspace : input.path.join(home, trustedKeysFile)

  return { files: home === undefined ? [workspace] : [workspace, user], created: user }
}

/** The file `enroll --write` edits: the one `readTrustedKeys` reads, else the installation's own. */
export const trustedKeysWriteTarget = Effect.fn('trusted keys write target')(function* (input: {
  readonly root: string
  readonly env: Readonly<Record<string, string | undefined>>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { files, created } = trustedKeysFiles({ ...input, path })
  for (const file of files) if (yield* fs.exists(file)) return file

  return created
})

export class TrustedKeysMissing extends Schema.TaggedError<TrustedKeysMissing>()('TrustedKeysMissing', {
  files: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

export class TrustedKeysInvalid extends Schema.TaggedError<TrustedKeysInvalid>()('TrustedKeysInvalid', {
  file: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The setup step: one command makes this machine's own line, and the others are added from their own output. */
const trustedKeysHint = (created: string) =>
  `Run \`node tooling/cache/main.ts enroll --write\` on this machine: it writes ${created} with this machine's public key. Then add each other machine's name and public key to that file, copied from its own \`enroll\` output. The file holds names and public keys only, never a seed.`

/** The enrolled keys, read from the first trust file that exists; a missing or undecodable file names the setup step. */
export const readTrustedKeys = Effect.fn('trusted keys read')(function* (input: {
  readonly root: string
  readonly env: Readonly<Record<string, string | undefined>>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { files, created } = trustedKeysFiles({ ...input, path })
  for (const file of files) {
    if (!(yield* fs.exists(file))) continue
    const text = yield* fs.readFileString(file)
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TrustedKeys))(text).pipe(
      Effect.mapError(
        error =>
          new TrustedKeysInvalid({
            file,
            message: `${file} does not decode: ${error.message}`,
            hint: `Run \`node tooling/cache/main.ts enroll --write\` into a new file, after moving ${file} aside: the decoded names are the ones to re-add by hand.`,
          }),
      ),
    )
  }

  return yield* new TrustedKeysMissing({
    files,
    message: `no trusted keys file: none of ${files.join(', ')} exists`,
    hint: trustedKeysHint(created),
  })
})

/**
 * The trusted keys after enrolling this machine's public key, sorted by name. Enrolling a name that is already listed
 * with a different key is refused: rotating a key is an explicit removal plus an addition, so a compromised machine
 * cannot be silently replaced by a new one holding its name.
 */
export const enrollKey = (input: { readonly trusted: TrustedKeys; readonly name: string; readonly publicKey: string }) => {
  const existing = input.trusted.keys.find(key => key.name === input.name)
  if (existing !== undefined && existing.publicKey === input.publicKey) return { trusted: input.trusted, changed: false } as const
  if (existing !== undefined)
    return {
      refused: `trusted-keys.json already lists ${input.name} with a different public key`,
      hint: `Remove the ${input.name} entry in its own commit (that revokes the old key at once), then enrol this one.`,
    } as const
  const keys = [...input.trusted.keys, { name: input.name, publicKey: input.publicKey }].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )
  return { trusted: { keys }, changed: true } as const
}

/** `trusted-keys.json` as it is written back: two-space JSON, one key per line block, newline at the end. */
export const trustedKeysJson = (trusted: TrustedKeys) =>
  `${JSON.stringify({ keys: [...trusted.keys].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) }, null, 2)}\n`
