import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * Claude Code's own model allow-list, written into the account's profile before a turn: its `availableModels` (and
 * `enforceAvailableModels`) in that profile's `settings.json`. The CLI applies the list to its `/model` picker, refuses
 * a `/fast` toggle that would switch the session onto a model outside it, and refuses a request that names one — which is
 * the only way to stop fast mode from moving a session off the model our thread asked for. A profile is ours (its own
 * `CLAUDE_CONFIG_DIR`), so writing its settings changes nobody else's Claude.
 *
 * Only the two keys are ours: every other key the file holds is written back as it was read, and the file is replaced
 * whole (write, then rename) so a Claude reading it never sees half of it. An empty list leaves the file alone: nobody
 * said what to allow, so nothing is claimed.
 */

/** A `settings.json` as Claude Code writes it: any JSON object, every key of which is written back as it was read. */
const ClaudeSettings = Schema.Record(Schema.String, Schema.Json)
type ClaudeSettings = typeof ClaudeSettings.Type

const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(ClaudeSettings))

const claudeSettingsFile = 'settings.json'

/**
 * `profileDir`'s settings with the models this installation allows: `availableModels` and `enforceAvailableModels` set,
 * or None when the file already says exactly that. Null input models (`undefined`) leaves the file untouched.
 */
const withAllowList = (settings: ClaudeSettings, models: ReadonlyArray<string>): Option.Option<ClaudeSettings> => {
  const current = settings['availableModels']
  const enforced = settings['enforceAvailableModels'] === true
  if (enforced && Array.isArray(current) && current.length === models.length && models.every(model => current.includes(model))) return Option.none()

  return Option.some({ ...settings, availableModels: [...models], enforceAvailableModels: true })
}

/**
 * Writes the allow-list into `profileDir`'s Claude settings (best effort: an unreadable file leaves the profile as it is,
 * and the CLI's own `availableModels` then stands as the person set it). A missing file starts empty: the CLI fills in the
 * rest on its first run.
 */
export const writeClaudeAvailableModels = (profileDir: string, models: ReadonlyArray<string>): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    if (models.length === 0) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = path.join(profileDir, claudeSettingsFile)
    const settings = (yield* fs.exists(target))
      ? Option.flatMap(yield* Effect.option(fs.readFileString(target)), decodeSettings)
      : Option.some<ClaudeSettings>({})
    // A file that exists and does not decode stays as it is: it is the person's, and writing our two keys over a `{}` we
    // made up would drop every other setting it holds, including the ones the CLI needs to start at all.
    if (Option.isNone(settings)) return
    const next = withAllowList(settings.value, models)
    if (Option.isNone(next)) return
    yield* fs.makeDirectory(profileDir, { recursive: true })
    const temporary = `${target}.notrecode-${yield* Clock.currentTimeMillis}`
    yield* fs.writeFileString(temporary, `${JSON.stringify(next.value, null, 2)}\n`, { mode: 0o600 })
    yield* fs.rename(temporary, target)
  }).pipe(Effect.ignore, Effect.withSpan('claude available models'))
