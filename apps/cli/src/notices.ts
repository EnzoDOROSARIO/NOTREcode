import type { Notice, NoticesShape } from '@notrecode/kernel/notices'
import { runtimePaths } from '@notrecode/runtime'
import { Effect, FileSystem, Option, Path, Ref, Schema } from 'effect'
import { Output, sinkRenderContext } from './output.ts'
import { CliSettings } from './settings.ts'

/**
 * `<home>/notices.json`: the notices this installation has already shown, by id and when. The file holds nothing else,
 * so losing it costs one repeated line and no setting — every read and write here is best-effort.
 */
const Shown = Schema.Struct({ shown: Schema.Record(Schema.String, Schema.String) })
const decodeShown = Schema.decodeUnknownOption(Schema.fromJsonString(Shown))

const shownOf = (text: string): Readonly<Record<string, string>> => Option.match(decodeShown(text), { onNone: () => ({}), onSome: each => each.shown })

/**
 * The CLI's notice channel: one line on stderr, in the CLI's own voice, once per project per installation.
 *
 * It prints where a person is reading a terminal and asked for a result — never under `--json` (stderr belongs to the
 * envelope), never under `--quiet`, and never when stdout is piped into another program (golden rule 11: a notice is for
 * the person, not for the next command in the pipeline). `notre doctor` and `notre trust status` keep reporting the same
 * facts as their own output, so silencing the line loses nothing a person cannot ask for.
 */
export const noticeSink = Effect.gen(function* () {
  const out = yield* Output
  const settings = yield* CliSettings
  const sink = yield* sinkRenderContext
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const paths = yield* runtimePaths({ project: null }).pipe(Effect.orElseSucceed(() => undefined))
  const file = paths === undefined ? undefined : path.join(paths.home, 'notices.json')
  // Within one process the same notice is the same line twice: the file remembers across commands, this across the
  // generations of one boot, where writing the file again would be pure cost.
  const raised = yield* Ref.make<ReadonlySet<string>>(new Set())

  const shown: Effect.Effect<Readonly<Record<string, string>>> =
    file === undefined
      ? Effect.succeed({})
      : fs.readFileString(file).pipe(
          Effect.map(shownOf),
          Effect.orElseSucceed(() => ({})),
        )
  const remember = (id: string) =>
    file === undefined
      ? Effect.void
      : Effect.flatMap(shown, previous =>
          fs.writeFileString(file, `${JSON.stringify({ shown: { ...previous, [id]: new Date().toISOString() } }, null, 2)}\n`),
        ).pipe(Effect.orElseSucceed(() => undefined))
  const raise = (notice: Notice) =>
    Effect.gen(function* () {
      if (settings.json || settings.quiet || !sink.stdoutIsTerminal) return
      // One atomic claim, before anything suspends: two raises of one id can interleave at the disk read, and each of
      // them would then find the other unclaimed and print the line.
      const claimed = yield* Ref.modify(raised, current => (current.has(notice.id) ? [false, current] : ([true, new Set(current).add(notice.id)] as const)))
      if (!claimed) return
      if ((yield* shown)[notice.id] !== undefined) return
      yield* out.status(notice.line)
      yield* remember(notice.id)
    }).pipe(Effect.orElseSucceed(() => undefined))
  return { raise } satisfies NoticesShape
})
