import { Effect, FileSystem, Option, Schema } from 'effect'

/**
 * Which vitest project (`vitest.config.ts`) runs a `*.system.test.ts` file. The gate's system step and the run after the
 * push start `--project system`, which excludes a quarantined file and never collects an acceptance one: started there,
 * both answer "No test files found" and exit 1 (2026-12-23, 5d27939c: two such files were reported as red on main).
 */
export type SystemProjectName = 'system' | 'acceptance' | 'quarantine'

const Quarantine = Schema.fromJsonString(Schema.Struct({ entries: Schema.Array(Schema.Struct({ file: Schema.String })) }))

/** The list, from the root of a checkout. */
export const quarantineList = 'tooling/quarantine/quarantine.json'

export class SystemProject {
  static of(file: string, quarantined: ReadonlySet<string>): SystemProjectName {
    if (quarantined.has(file)) return 'quarantine'

    return file.startsWith('verification/acceptance/') ? 'acceptance' : 'system'
  }

  /** The files the checkout in the working directory quarantines; none when it has no list that reads. */
  static readonly quarantined = SystemProject.quarantinedIn('.')

  /** The files the checkout in `cwd` quarantines. */
  static quarantinedIn(cwd: string) {
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const text = yield* fs.readFileString(`${cwd}/${quarantineList}`).pipe(Effect.orElseSucceed(() => ''))

      return Option.getOrElse(SystemProject.listedIn(text), () => new Set<string>())
    })
  }

  /** The files one version of the list names; `none` when it is no list. */
  static listedIn(text: string): Option.Option<ReadonlySet<string>> {
    return Option.map(Schema.decodeUnknownOption(Quarantine)(text), list => new Set(list.entries.map(entry => entry.file)))
  }
}
