import { SecretBackendFailure, type SecretBackend } from '@notrecode/runtime-contracts/secret-backends'
import { Effect, FileSystem, Option, Path, Redacted, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from './run.ts'

/** `security` answers this when no item matches: the same "not found" the file store gets from a missing key. */
const itemNotFound = 44

/** `/usr/bin/security`: an absolute path, so a PATH entry cannot stand in for the keychain tool. */
const security = '/usr/bin/security'

/** The names index holds aliases only, never values: the keychain has no cheap way to list what it holds. */
const namesDocument = Schema.fromJsonString(Schema.Array(Schema.String))
const namesFile = 'keychain-names.json'

/** The login keychain `security unlock-keychain` names in this store's `next` command. */
const loginKeychain = '~/Library/Keychains/login.keychain-db'

/**
 * The argv of the write: `-w` last, so `security` reads the value twice from stdin. A value never reaches this array.
 */
export const addArguments = (namespace: string, alias: string): ReadonlyArray<string> => [
  'add-generic-password',
  '-U',
  '-s',
  namespace,
  '-a',
  alias,
  '-l',
  `notrecode ${alias}`,
  '-w',
]

export interface KeychainOptions {
  /** The installation home: the names index lives in `<home>/secrets/keychain-names.json`. */
  readonly home: string
  /** The keychain service name: `notrecode` for `~/.notrecode`, `notrecode-<hash>` for any other home. */
  readonly namespace: string
  /** Overrides the names index directory (a test's scratch folder); production uses `<home>/secrets`. */
  readonly directory?: string | undefined
  /** Overrides `/usr/bin/security`, for a test that pins its own binary. */
  readonly binary?: string | undefined
}

/**
 * The macOS keychain through `/usr/bin/security`: the value is written twice on stdin (`-w` reads it twice, and `-w
 * VALUE` would put it in `ps`), read back with `find-generic-password -w`, and deleted with `delete-generic-password`.
 * Item names are kept in a names-only index beside the file store, because dumping the keychain to list them is noisy.
 * Nothing prompts: this process created the item, so it is on the item's ACL.
 */
export const keychainBackend = (
  options: KeychainOptions,
): Effect.Effect<SecretBackend, never, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    // The spawner is captured here, so the operations this backend registers carry no requirement of their own.
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const binary = options.binary ?? security
    const directory = options.directory ?? path.join(options.home, 'secrets')
    const index = path.join(directory, namesFile)
    const next = `Unlock the login keychain: \`security unlock-keychain ${loginKeychain}\`.`
    const fail = (message: string, hint: string = next) => new SecretBackendFailure({ backend: 'keychain', message, hint })
    const command = (args: ReadonlyArray<string>) => run(spawner, binary, { backend: 'keychain', args, next })

    const readNames: Effect.Effect<ReadonlyArray<string>, SecretBackendFailure> = Effect.gen(function* () {
      const present = yield* fs.exists(index).pipe(Effect.mapError(() => fail(`could not check whether ${index} exists`)))
      if (!present) return []
      const info = yield* fs.stat(index).pipe(Effect.mapError(() => fail(`could not inspect ${index}`)))
      if ((info.mode & 0o777) !== 0o600)
        return yield* Effect.fail(
          fail(`${index} is mode ${(info.mode & 0o777).toString(8)}, not 600`, `Run \`chmod 600 ${index}\` and \`chmod 700 ${directory}\`, then retry.`),
        )
      const text = yield* fs.readFileString(index).pipe(Effect.mapError(() => fail(`could not read ${index}`)))
      return yield* Schema.decodeUnknownEffect(namesDocument)(text).pipe(
        Effect.mapError(() => fail(`${index} is not a JSON array of aliases`, `Repair or delete ${index}: it holds the aliases this store wrote, names only.`)),
      )
    })

    const writeNames = (names: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 }).pipe(Effect.mapError(() => fail(`could not create ${directory}`)))
        const temporary = path.join(directory, `${namesFile}.${globalThis.crypto.randomUUID()}.tmp`)
        yield* fs.writeFileString(temporary, `${JSON.stringify(names)}\n`, { mode: 0o600 }).pipe(Effect.mapError(() => fail(`could not write ${temporary}`)))
        yield* fs.rename(temporary, index).pipe(Effect.mapError(() => fail(`could not replace ${index}`)))
      })

    /**
     * Whether the login keychain is unlocked: `show-keychain-info` answers without prompting either way. A store that
     * cannot be asked at all reports `locked` with the unlock command, which is what a probe must answer (never fail).
     */
    const unlocked = command(['show-keychain-info']).pipe(
      Effect.map(answer => answer.exitCode === 0),
      Effect.catchTag('SecretBackendFailure', () => Effect.succeed(false)),
    )
    // The probe cannot require services: whether the binary is there is read once, when this backend is created.
    const installed = yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => true))

    return {
      id: 'keychain',
      label: 'the macOS keychain',
      kind: 'os',
      order: 10,
      platforms: ['darwin'],
      probe: Effect.gen(function* () {
        if (!installed)
          return {
            state: 'missing' as const,
            location: 'the macOS keychain',
            next: `Install the macOS command line tools (\`xcode-select --install\`): they ship ${binary}.`,
          }
        const location = `the macOS keychain (service ${options.namespace})`
        return (yield* unlocked) ? { state: 'ready' as const, location, next: null } : { state: 'locked' as const, location, next }
      }),
      get: alias =>
        Effect.gen(function* () {
          const answer = yield* command(['find-generic-password', '-s', options.namespace, '-a', alias, '-w'])
          if (answer.exitCode === itemNotFound) return Option.none()
          if (answer.exitCode !== 0) return yield* Effect.fail(fail(`could not read ${alias} from the keychain (${binary} exited ${String(answer.exitCode)})`))

          const text = answer.stdout.endsWith('\n') ? answer.stdout.slice(0, -1) : answer.stdout
          return Option.some(Redacted.make(text))
        }),
      names: readNames,
      set: input =>
        Effect.gen(function* () {
          const previous = yield* readNames
          // `-w` as the last option reads the value from stdin twice, so it never appears in the child's argv.
          const answer = yield* run(spawner, binary, {
            backend: 'keychain',
            args: addArguments(options.namespace, input.alias),
            stdin: { value: input.value, repeat: 2 },
            next,
          })
          if (answer.exitCode !== 0)
            return yield* Effect.fail(fail(`could not store ${input.alias} in the keychain (${binary} exited ${String(answer.exitCode)})`))
          if (!previous.includes(input.alias)) yield* writeNames([...previous, input.alias])

          return { location: `the macOS keychain (service ${options.namespace})` }
        }),
      remove: alias =>
        Effect.gen(function* () {
          const previous = yield* readNames
          const answer = yield* command(['delete-generic-password', '-s', options.namespace, '-a', alias])
          if (answer.exitCode === itemNotFound) {
            if (previous.includes(alias)) yield* writeNames(previous.filter(name => name !== alias))
            return false
          }
          if (answer.exitCode !== 0)
            return yield* Effect.fail(fail(`could not delete ${alias} from the keychain (${binary} exited ${String(answer.exitCode)})`))
          yield* writeNames(previous.filter(name => name !== alias))

          return true
        }),
    } satisfies SecretBackend
  })
