import { Array, Clock, Config, Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * Claude Code asks once per folder whether to trust it and records the answer in its own `.claude.json`
 * (`projects[<folder>].hasTrustDialogAccepted`). An account's profile is its own `CLAUDE_CONFIG_DIR`, so a folder the
 * person trusted in their own Claude is a stranger there, and a `claude -p` turn, which cannot show the dialog, ignores
 * that folder's `.claude/settings.json` permissions. A local turn keeps the person's own trust decisions: their `true`
 * answers are copied into the profile before it runs. Only that flag is written and only to add `true`, so nothing a
 * profile already trusts is revoked and no other key of either file is read into the other.
 */

/** A `.claude.json` as Claude Code writes it: any JSON object, every key of which is written back as it was read. */
const ClaudeState = Schema.Record(Schema.String, Schema.Json)
type ClaudeState = typeof ClaudeState.Type
type Json = Schema.Json

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(ClaudeState))

// SAFETY: a JSON value that is an object and not an array or null is a record of JSON values.
const objectOf = (value: Json | undefined): Readonly<Record<string, Json>> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, Json>>) : undefined

const trusts = (entry: Json | undefined) => objectOf(entry)?.['hasTrustDialogAccepted'] === true

/** The folders `own` trusts, as Claude Code records them. */
const trustedFolders = (own: ClaudeState): ReadonlyArray<string> =>
  Object.entries(objectOf(own['projects']) ?? {}).flatMap(([folder, entry]) => (trusts(entry) ? [folder] : []))

/** The profile's file with every folder in `folders` trusted, or none when it already trusts them all. */
const withTrusted = (profile: ClaudeState, folders: ReadonlyArray<string>): Option.Option<ClaudeState> => {
  const projects = objectOf(profile['projects']) ?? {}
  const missing = folders.filter(folder => !trusts(projects[folder]))
  if (Array.isReadonlyArrayEmpty(missing)) return Option.none()
  const added: Record<string, Json> = {}
  for (const folder of missing) added[folder] = { ...objectOf(projects[folder]), hasTrustDialogAccepted: true }
  return Option.some({ ...profile, projects: { ...projects, ...added } })
}

/** The person's own `.claude.json`: `$CLAUDE_CONFIG_DIR/.claude.json` when that is set, else `~/.claude.json`. */
const ownFile = Effect.gen(function* () {
  const path = yield* Path.Path
  const configDir = yield* Effect.map(Config.option(Config.String('CLAUDE_CONFIG_DIR')), Option.getOrUndefined)
  if (configDir !== undefined) return Option.some(path.join(configDir, '.claude.json'))
  const home = yield* Effect.map(Config.option(Config.String('HOME')), Option.getOrUndefined)

  return home === undefined ? Option.none<string>() : Option.some(path.join(home, '.claude.json'))
})

/**
 * Copies the person's trusted folders into the profile at `profileDir`. Best effort: an unreadable file on either side
 * leaves the profile as it is, and the write replaces the file whole (write, then rename) so a Claude reading it never
 * sees half of it.
 */
export const carryClaudeTrust = (profileDir: string): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const source = yield* ownFile
    const target = path.join(profileDir, '.claude.json')
    if (Option.isNone(source) || path.resolve(source.value) === path.resolve(target)) return
    const read = (file: string) => Effect.map(Effect.option(fs.readFileString(file)), Option.flatMap(decodeState))
    const own = yield* read(source.value)
    if (Option.isNone(own)) return
    const folders = trustedFolders(own.value)
    if (Array.isReadonlyArrayEmpty(folders)) return
    // A profile Claude has not written yet starts empty: the CLI fills in the rest of the file on its first run.
    const profile = (yield* fs.exists(target)) ? yield* read(target) : Option.some<ClaudeState>({})
    if (Option.isNone(profile)) return
    const next = withTrusted(profile.value, folders)
    if (Option.isNone(next)) return
    const temporary = `${target}.notrecode-${yield* Clock.currentTimeMillis}`
    yield* fs.writeFileString(temporary, `${JSON.stringify(next.value, null, 2)}\n`, { mode: 0o600 })
    yield* fs.rename(temporary, target)
  }).pipe(Effect.ignore, Effect.withSpan('claude trust carry'))
