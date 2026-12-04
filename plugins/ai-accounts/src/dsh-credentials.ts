import { type SecretBackend, SecretBackendFailure } from '@maocode/runtime-contracts/secret-backends'
import { Config, Effect, FileSystem, Option, Path, Redacted, Schema } from 'effect'
import { parse } from 'yaml'

/**
 * DSH's file-backed credential store (`@deepseek-ai/dsh-credentials-local`, `<DSH_HOME>/.credentials.yaml`) maps an
 * environment variable name to the key a DSH account names in `apiKeyEnv` (`refs:`), next to OAuth state it keeps for
 * its own plugins (`records:`). This backend answers `secret:<NAME>` from `refs` only, read when a call resolves it:
 * the key is never copied into maocode, written, logged or sent to a client, and `records` is never looked at. It is
 * read-only and sits after maocode's own stores, so a key saved with `mao secrets set` always wins.
 */
const backendId = 'dsh'

/** The file holds a handful of keys; past this bound it is not DSH's credential store. Checked before it is parsed. */
const fileLimitBytes = 64 * 1024

const Document = Schema.Struct({ refs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })

const failure = (message: string) =>
  new SecretBackendFailure({
    backend: backendId,
    message,
    hint: 'Open DSH and re-save the key in its settings, or store it in maocode instead: mao secrets set <NAME>.',
  })

export const dshCredentialsBackend = (options: { readonly file: string; readonly fs: FileSystem.FileSystem }): SecretBackend => {
  const fs = options.fs
  /** The `refs` section as name → value; an absent file is an empty store, anything unreadable is a failure. */
  const refs = Effect.gen(function* () {
    const info = yield* Effect.option(fs.stat(options.file))
    if (Option.isNone(info)) return new Map<string, string>()
    if (info.value.type !== 'File' || Number(info.value.size) > fileLimitBytes) return yield* failure(`${options.file} is not DSH's credential store`)
    const text = yield* fs.readFileString(options.file).pipe(Effect.mapError(() => failure(`${options.file} could not be read`)))
    // The parser's own message can quote the file, so only the error's name travels: never a line of it.
    const document = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(Document)(parse(text) ?? {}),
      catch: cause => failure(`${options.file} is not DSH's credential store (${cause instanceof Error ? cause.name : 'unreadable'})`),
    })
    return new Map(
      Object.entries(document.refs ?? {}).flatMap(([name, value]) => (typeof value === 'string' && value.trim() !== '' ? [[name, value.trim()] as const] : [])),
    )
  })
  return {
    id: backendId,
    label: 'DSH credentials',
    kind: 'file',
    // After the plain file store (90): maocode's own stores answer first.
    order: 95,
    platforms: ['darwin', 'linux', 'win32'],
    probe: Effect.map(Effect.option(fs.stat(options.file)), info =>
      Option.isSome(info)
        ? { state: 'ready' as const, location: options.file, next: null }
        : { state: 'missing' as const, location: options.file, next: 'Nothing to do: maocode reads the keys DSH saved once DSH has saved one.' },
    ),
    get: alias => Effect.map(refs, entries => Option.map(Option.fromNullishOr(entries.get(alias)), value => Redacted.make(value))),
    names: Effect.map(refs, entries => [...entries.keys()]),
  }
}

const variable = (name: string) => Effect.orElseSucceed(Config.option(Config.String(name)), () => Option.none<string>())

/** DSH's credential file: `$DSH_HOME/.credentials.yaml`, else `~/.dsh/.credentials.yaml`; none without a home. */
export const dshCredentialsFile = Effect.gen(function* () {
  const path = yield* Path.Path
  const set = (value: Option.Option<string>) =>
    Option.filter(
      Option.map(value, each => each.trim()),
      each => each.startsWith('/'),
    )
  const dshHome = set(yield* variable('DSH_HOME'))
  if (Option.isSome(dshHome)) return Option.some(path.join(dshHome.value, '.credentials.yaml'))
  return Option.map(set(yield* variable('HOME')), home => path.join(home, '.dsh', '.credentials.yaml'))
})
