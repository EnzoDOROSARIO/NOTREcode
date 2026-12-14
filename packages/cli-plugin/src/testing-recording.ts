import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { scrub, writeRecording } from './testing-scrub.ts'

/** A recorded CLI output: golden rule 9. `directory` is the owning plugin's `artifacts/`, never the app's. */
export interface RecordedOutput {
  readonly directory: string
  readonly name: string
  readonly command: string
  readonly text: string
  readonly replace: ReadonlyArray<readonly [string, string]>
}

/**
 * Recorded CLI output (golden rule 9), written only with `NOTRECODE_SCREENSHOTS=1` so a normal run never rewrites the
 * committed samples. Ids, temp paths and timestamps become placeholders (`scrub`), so two recordings of the same session
 * are byte-identical.
 */
export const recordOutput = Effect.fn('output record')(function* (options: RecordedOutput) {
  const enabled = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
  if (enabled !== '1') return
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(options.directory, { recursive: true })
  const home = Option.getOrUndefined(yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none())))
  const written = scrub({ text: options.text, replace: options.replace, home })
  yield* writeRecording({ file: path.join(options.directory, `${options.name}.txt`), text: `$ ${options.command}\n${written}` })
})
