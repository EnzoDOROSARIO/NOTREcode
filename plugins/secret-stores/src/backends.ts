import { Host } from '@notrecode/host'
import type { SecretBackend } from '@notrecode/runtime-contracts/secret-backends'
import { Digest } from 'effect/crypto'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { fileBackend } from './file.ts'
import { keychainBackend } from './keychain.ts'
import { secretServiceBackend } from './secret-service.ts'
import { wincredBackend } from './wincred.ts'

/** The service name the standard home uses: a person moving homes keeps the same keychain items. */
const standardNamespace = 'notrecode'

/**
 * The keychain service (macOS) and Secret Service service/attribute (Linux) name: `notrecode` for the standard home
 * (`~/.notrecode`), `notrecode-<first 8 hex of sha256(home)>` otherwise, so a scratch home, a test and another installation
 * never read this person's items.
 */
export const namespaceOf = (home: string): Effect.Effect<string, never, Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    // An unreadable HOME is treated as non-standard: a hashed namespace never reads another home's items.
    const user = yield* Config.option(Config.String('HOME')).pipe(Effect.catchTag('ConfigError', () => Effect.succeed(Option.none<string>())))
    const standard = Option.isSome(user) ? path.join(user.value, '.notrecode') : undefined
    if (standard !== undefined && path.resolve(home) === path.resolve(standard)) return standardNamespace
    const hex = yield* Effect.gen(function* () {
      const digest = yield* Digest.Digest
      return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(path.resolve(home)))
    }).pipe(Effect.provide(Digest.layerWebCrypto))

    return `${standardNamespace}-${hex.slice(0, 8)}`
  }).pipe(Effect.withSpan('secret store namespace'))

/**
 * Every backend this platform has, in lookup order: the OS keyring first (`keychain` on macOS, `secret-service` on
 * Linux, the Credential Manager row on Windows), then the plain file store every platform has. A platform's keyring
 * that cannot be read reports why, and the chain then falls back to the file, which `notre secrets set` names in its
 * output.
 */
export const defaultBackends = (options: {
  readonly home: string
  readonly platform: string
}): Effect.Effect<ReadonlyArray<SecretBackend>, never, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const host = yield* Host
    const namespace = yield* namespaceOf(options.home)
    const file = yield* fileBackend({ home: options.home })
    const os =
      options.platform === 'darwin'
        ? [yield* keychainBackend({ home: options.home, namespace, directory: path.join(options.home, 'secrets') })]
        : options.platform === 'linux'
          ? [yield* secretServiceBackend({ namespace, environment: yield* host.env })]
          : [wincredBackend]

    return [...os, file]
  })
