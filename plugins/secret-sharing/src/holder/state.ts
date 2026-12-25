import { Effect, FileSystem, Option, Path, Schema, Semaphore } from 'effect'
import { KeyGrant, KeyName, KeyRequestRefused, KeyUse } from './shapes.ts'
import { grantFault } from './rules.ts'

/**
 * The holder's own folder: `keys.json` (each key with its grant), `uses.jsonl` (one line per use, only ever added to)
 * and `stopped`, whose presence stops all use. Files and not the installation's database, because that belongs to the
 * agents' user and these must not. Every failure here has a fixed text, so nothing read from them can reach a caller.
 */

const StoredKey = Schema.Struct({ name: KeyName, value: Schema.String, grant: KeyGrant })
export type StoredKey = typeof StoredKey.Type

const StoredKeys = Schema.fromJsonString(Schema.Array(StoredKey))
const UseLine = Schema.fromJsonString(KeyUse)

const storage = (message: string) =>
  new KeyRequestRefused({ reason: 'storage', message, hint: 'Ask the person who runs the key holder to check its folder and its free disk space.' })

const invalid = (message: string) =>
  new KeyRequestRefused({ reason: 'not-allowed', message, hint: 'Correct it and run the command again; nothing was stored.' })

/** Long enough that taking it out of an answer never mangles ordinary text, and safe in a header. */
const isKeyValue = (value: string) => /^[\x21-\x7e]{12,2048}$/u.test(value)

export const openState = Effect.fn('key holder open')(function* (directory: string, user = globalThis.process.getuid?.()) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files = { keys: path.join(directory, 'keys.json'), uses: path.join(directory, 'uses.jsonl'), stopped: path.join(directory, 'stopped') }
  const oneLine = yield* Semaphore.make(1)

  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 }).pipe(Effect.mapError(() => storage('the holder’s folder could not be made')))

  const folder = yield* fs.stat(directory).pipe(Effect.mapError(() => storage('the holder’s folder could not be read')))
  const looked = [folder, ...Option.toArray(yield* Effect.option(fs.stat(files.keys)))]
  if (looked.some(info => (info.mode & 0o077) !== 0)) return yield* storage('other users can open the holder’s folder or its key file, so it does not start')
  // Who owns a file can open it again at any time, whatever its mode says now.
  if (user !== undefined && looked.some(info => Option.getOrElse(info.uid, () => user) !== user))
    return yield* storage('the holder’s folder or its key file belongs to another user, so it does not start')

  const keys = Effect.gen(function* () {
    if (!(yield* fs.exists(files.keys))) return []
    return yield* Schema.decodeEffect(StoredKeys)(yield* fs.readFileString(files.keys))
  }).pipe(Effect.mapError(() => storage('the key list could not be read')))

  const writeKeys = (next: ReadonlyArray<StoredKey>) =>
    Effect.gen(function* () {
      const text = yield* Schema.encodeEffect(StoredKeys)(next)
      const draft = `${files.keys}.next`
      yield* fs.remove(draft, { force: true })
      yield* fs.writeFileString(draft, text, { mode: 0o600, flag: 'wx' })
      yield* fs.rename(draft, files.keys)
    }).pipe(Effect.mapError(() => storage('the key list could not be written')))

  return {
    keys,
    add: (key: StoredKey) =>
      Effect.gen(function* () {
        const known = yield* keys
        if (known.some(each => each.name === key.name)) return yield* invalid(`there is already a key called ${key.name}; remove it first`)
        if (!isKeyValue(key.value)) return yield* invalid('the key must be 12 to 2048 plain characters without a space')
        const fault = grantFault(key.grant)
        if (fault !== null) return yield* invalid(fault)
        yield* writeKeys([...known, key])
      }),
    remove: (name: string) => Effect.flatMap(keys, known => writeKeys(known.filter(each => each.name !== name))),
    /** A switch that cannot be read counts as off. */
    stopped: fs.exists(files.stopped).pipe(Effect.orElseSucceed(() => true)),
    stop: fs.writeFileString(files.stopped, '', { mode: 0o600 }).pipe(Effect.mapError(() => storage('the stop could not be written'))),
    resume: fs.remove(files.stopped, { force: true }).pipe(Effect.mapError(() => storage('the stop could not be taken away'))),
    record: (use: KeyUse) =>
      oneLine
        .withPermit(Effect.flatMap(Schema.encodeEffect(UseLine)(use), line => fs.writeFileString(files.uses, `${line}\n`, { flag: 'a', mode: 0o600 })))
        .pipe(Effect.mapError(() => storage('the use could not be written down'))),
    uses: (limit: number) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(files.uses))) return []
        const lines = (yield* fs.readFileString(files.uses)).split('\n').filter(line => line !== '')

        return lines
          .slice(-limit)
          .toReversed()
          .flatMap(line => Option.toArray(Schema.decodeOption(UseLine)(line)))
      }).pipe(Effect.mapError(() => storage('the log could not be read'))),
  }
})

export type HolderState = Effect.Success<ReturnType<typeof openState>>
