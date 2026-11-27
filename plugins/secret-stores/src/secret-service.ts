import { SecretBackendFailure, type SecretBackend } from '@maocode/runtime-contracts/secret-backends'
import { Effect, FileSystem, Option, Path, Redacted } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { BackendBinaries, run } from './run.ts'

/** `secret-tool` exits 1 when nothing matches: the store is usable, it just does not hold that alias. */
const noMatch = 1

const service = 'service'
const account = 'account'

/** The install command per distribution family, in the user's words: the one step that makes this store usable. */
const install = 'Install `secret-tool`: `sudo apt install libsecret-tools` (Debian/Ubuntu) or `sudo dnf install libsecret` (Fedora), then retry.'

/** A running daemon is what implements the service: the keyring package ships it, and no keyring means the file store. */
const noDaemon =
  'Install `gnome-keyring`, the daemon that provides the Secret Service: `sudo apt install gnome-keyring`. Or use the plain file backend: `mao config set secret-stores.writeTo file`.'

/** No session bus means no Secret Service at all, whatever the desktop: the file store is then the one that works. */
const noBus = 'Use the plain file backend instead: `mao config set secret-stores.writeTo file`; `mao secrets set` then names that file in its output.'

const locked =
  'Unlock the login keyring (it unlocks with your desktop session). On a headless machine, start a session bus first: `dbus-run-session -- gnome-keyring-daemon --unlock`. Or use the plain file backend: `mao config set secret-stores.writeTo file`.'

export interface SecretServiceOptions {
  /** The Secret Service service name: `maocode` for `~/.maocode`, `maocode-<hash>` for any other home. */
  readonly namespace: string
  /** Overrides `secret-tool`, for a test that pins its own binary. */
  readonly binary?: string | undefined
  /** The environment to read `DBUS_SESSION_BUS_ADDRESS` from (`Host.env` in production); read once, at creation. */
  readonly environment?: Readonly<Record<string, string | undefined>> | undefined
}

/**
 * The Linux Secret Service through `secret-tool`: values go in on stdin, out on stdout, and the item is labelled with
 * the alias. It needs a session bus (`DBUS_SESSION_BUS_ADDRESS`) and an unlocked login keyring: without the bus the
 * store reports `unsupported` with the file backend as the way out, and a locked collection reports `locked` with the
 * unlock command, so `secrets.set` falls back to the file and says where the key actually went.
 */
export const secretServiceBackend = (
  options: SecretServiceOptions,
): Effect.Effect<SecretBackend, never, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    // The spawner is captured here, so the operations this backend registers carry no requirement of their own.
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const named = options.binary ?? 'secret-tool'
    // A bare name is started by path: `ChildProcess.make` would search PATH on the real environment, not the one the
    // installation reported (`Host.env`) and this backend was built from.
    const binary = yield* BackendBinaries.resolve(named)
    const location = `the Secret Service keyring (service ${options.namespace})`
    const fail = (message: string, hint: string = locked) => new SecretBackendFailure({ backend: 'secret-service', message, hint })
    const command = (args: ReadonlyArray<string>) => run(spawner, binary, { backend: 'secret-service', args, next: locked })
    // The probe cannot require services, so the bus address and the binary's presence are read once, at creation.
    const bus = options.environment?.['DBUS_SESSION_BUS_ADDRESS']
    const hasSessionBus = bus !== undefined && bus !== ''
    const installed = yield* BackendBinaries.onPath(named)
    // What `search` says when the bus answers but nobody owns org.freedesktop.secrets: no lockdown, no prompt, no keyring.
    const noService = /org\.freedesktop\.secrets was not (?:found|provided)/u

    return {
      id: 'secret-service',
      label: 'the Secret Service keyring',
      kind: 'os',
      order: 10,
      platforms: ['linux'],
      probe: Effect.gen(function* () {
        if (!hasSessionBus) return { state: 'unsupported' as const, location: `${location}, unreachable: no session bus`, next: noBus }
        if (!installed) return { state: 'missing' as const, location, next: install }
        // A search is read-only: 0 or 1 with nothing on stderr is a usable keyring, anything else means it cannot be read.
        const answer = yield* command(['search', '--all', service, options.namespace]).pipe(
          Effect.catchTag('SecretBackendFailure', () => Effect.succeed({ exitCode: null, stdout: '', stderr: '' })),
        )
        if (answer.exitCode === 0 || (answer.exitCode === noMatch && answer.stderr.trim() === '')) return { state: 'ready' as const, location, next: null }
        // A bus without an owner of org.freedesktop.secrets is no keyring either: reporting it locked sends the reader to
        // an unlock prompt no agent can answer, on a machine where the file store is the one that works.
        if (noService.test(answer.stderr))
          return { state: 'unsupported' as const, location: `${location}, unreachable: no keyring on the session bus`, next: noDaemon }
        return { state: 'locked' as const, location, next: locked }
      }),
      get: alias =>
        Effect.gen(function* () {
          const answer = yield* command(['lookup', service, options.namespace, account, alias])
          if (answer.exitCode === noMatch) return Option.none()
          if (answer.exitCode !== 0)
            return yield* Effect.fail(fail(`could not read ${alias} from the Secret Service (${binary} exited ${String(answer.exitCode)})`))
          const text = answer.stdout.endsWith('\n') ? answer.stdout.slice(0, -1) : answer.stdout
          return Option.some(Redacted.make(text))
        }),
      names: Effect.gen(function* () {
        const answer = yield* command(['search', '--all', service, options.namespace])
        // Fail closed: a locked keyring exits 1 with an error, and reading that as "no aliases" would let a removal
        // report nothing stored while the key is still there.
        if (answer.exitCode !== 0 && !(answer.exitCode === noMatch && answer.stderr.trim() === ''))
          return yield* Effect.fail(fail(`could not list the aliases the Secret Service holds (${binary} exited ${String(answer.exitCode)})`))
        // `secret-tool search` prints an item's path, label, secret and schema on stdout, but every `attribute.<key> = <value>`
        // line through `g_printerr` (libsecret `tool/secret-tool.c`, `on_retrieve_secret`): on stderr. Reading one stream
        // alone reports every keyring as empty however many items it holds, so both are searched.
        const listing = `${answer.stdout}\n${answer.stderr}`
        const names = [...listing.matchAll(/^attribute\.account = (.+)$/gmu)].flatMap(match => (match[1] === undefined ? [] : [match[1].trim()]))
        return [...new Set(names)]
      }),
      set: input =>
        Effect.gen(function* () {
          const answer = yield* run(spawner, binary, {
            backend: 'secret-service',
            args: ['store', `--label=maocode ${input.alias}`, service, options.namespace, account, input.alias],
            stdin: { value: input.value, newline: false },
            next: locked,
          })
          if (answer.exitCode !== 0)
            return yield* Effect.fail(fail(`could not store ${input.alias} in the Secret Service (${binary} exited ${String(answer.exitCode)})`))
          return { location }
        }),
      remove: alias =>
        Effect.gen(function* () {
          const answer = yield* command(['clear', service, options.namespace, account, alias])
          if (answer.exitCode === noMatch) return false
          if (answer.exitCode !== 0)
            return yield* Effect.fail(fail(`could not delete ${alias} from the Secret Service (${binary} exited ${String(answer.exitCode)})`))
          return true
        }),
    } satisfies SecretBackend
  })
