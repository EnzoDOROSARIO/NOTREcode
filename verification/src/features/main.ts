import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { Features } from './check.ts'

/**
 * `node --run features:check`: every plugin's `features.json`, checked against the files it names. `broken` (a missing
 * test, recording or screenshot, an unknown operation or VISION line, a duplicate id) exits 1; `missing` proof is
 * advisory until a plugin is capped in `verification/features/caps.json`. Not part of `pnpm run lint` while the UI churns.
 */

const usage = `node verification/src/features/main.ts <command> [flags]

  check [--plugin <p>] [--json] [--write]   decode and check every <package dir>/features.json; exit 1 on a broken
                                           reference or a plugin over its cap in verification/features/caps.json
    --plugin <p>                           only this plugin's file (must match its "plugin" field)
    --json                                 print the report as JSON
    --write                                seed or lower the caps to the current missing counts, and the uncovered-surfaces
                                           ratchet (verification/features/surfaces-cap.json) to the current count (never raises one)
  report [--vision] [--json]               the same check, as a short report; --vision adds each cited VISION.md line

A features.json lives in a plugin folder (next to the README its docs/catalog page names when it has one), in the user's terms: id, title, summary,
surfaces, operations, optional settings/vision/reach, and the proof that shows it working.`

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** A broken reference or a plugin over its cap: exit 1, with the fix already printed above. */
class FeaturesFailed extends Schema.TaggedError<FeaturesFailed>()('FeaturesFailed', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

/** The repository root: `verification/src/features/main.ts` is three directories below it. */
const repoRoot = Effect.gen(function* () {
  const path = yield* Path.Path

  return path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
})

interface Parsed {
  readonly command: string | undefined
  readonly plugin: string | undefined
  readonly json: boolean
  readonly write: boolean
  readonly vision: boolean
}

/** The flags while `parse` fills them in; it returns them as `Parsed`. */
interface ParsingArguments {
  command: string | undefined
  plugin: string | undefined
  json: boolean
  write: boolean
  vision: boolean
}

const parse = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const parsed: ParsingArguments = {
      command: undefined,
      plugin: undefined,
      json: false,
      write: false,
      vision: false,
    }
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] ?? ''
      if (arg === '--plugin') {
        const value = args[++index]
        if (value === undefined || value === '') return yield* new UsageError({ message: '--plugin needs a plugin id', hint: usage })
        parsed.plugin = value
        continue
      }
      if (arg === '--json') {
        parsed.json = true
        continue
      }
      if (arg === '--write') {
        parsed.write = true
        continue
      }
      if (arg === '--vision') {
        parsed.vision = true
        continue
      }
      if (arg.startsWith('-')) return yield* new UsageError({ message: `unknown argument ${arg}`, hint: usage })
      // The `features:check` script already passes `check`; a later `report` (or `check`) is the command the user means.
      if (arg === 'check' || arg === 'report') {
        parsed.command = arg
        continue
      }
      return yield* new UsageError({ message: `unexpected argument ${arg} after ${parsed.command ?? '(no command)'}`, hint: usage })
    }
    if (parsed.command !== 'check' && parsed.command !== 'report')
      return yield* new UsageError({ message: `unknown command ${parsed.command ?? '(none)'}`, hint: usage })

    return parsed satisfies Parsed
  })

const visionOf = Effect.fn('features vision')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(`${root}/VISION.md`).pipe(Effect.orElseSucceed(() => ''))

  return Features.visionLines(text)
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* repoRoot
  const parsed = yield* parse(yield* (yield* Stdio.Stdio).args)
  const report = yield* Features.run({ repoRoot: root, plugin: parsed.plugin })

  if (parsed.plugin !== undefined && report.plugins.length === 0)
    return yield* new UsageError({
      message: `no features.json declares plugin ${parsed.plugin}`,
      hint: `A features.json sits next to the README its docs/catalog page names; its \`plugin\` field is the id. Known plugins: ${report.catalogs === 0 ? 'none yet' : 'run without --plugin to list them'}.`,
    })

  if (parsed.write) {
    const capsFile = path.join(root, 'verification', 'features', 'caps.json')
    const caps = yield* Features.readCaps(root)
    const exists = yield* fs.exists(capsFile)
    yield* Features.writeCaps({ repoRoot: root, caps: Features.lowered({ caps, plugins: report.plugins, exists }) })
    yield* Console.log(`${exists ? 'Lowered' : 'Wrote'} ${path.relative(root, capsFile)} from the current missing counts.`)
    if (parsed.plugin === undefined) {
      yield* Features.writeSurfacesCap({ repoRoot: root, surfaces: report.surfaces })
      yield* Console.log(
        `Wrote verification/features/surfaces-cap.json: at most ${Math.min(report.surfaces.cap ?? report.surfaces.uncovered, report.surfaces.uncovered)} uncovered surfaces.`,
      )
    }
  }

  if (parsed.json) {
    yield* Console.log(JSON.stringify(report, null, 2))
  } else if (parsed.command === 'report') {
    yield* Console.log(Features.render(report))
    if (parsed.vision) yield* Console.log(`\n${Features.renderVision({ report, vision: yield* visionOf(root) })}`)
  } else {
    yield* Console.log(Features.render(report))
  }

  if (!Features.exitWorthy(report)) return 0
  const broken = report.findings.filter(finding => finding.kind === 'broken').length
  const surfacesOver =
    report.surfaces.cap !== undefined && report.surfaces.uncovered > report.surfaces.cap
      ? [`surfaces ${report.surfaces.uncovered} > ${report.surfaces.cap}`]
      : []
  const over = [...report.overCaps.map(overrun => `${overrun.plugin} ${overrun.missing} > ${overrun.cap}`), ...surfacesOver].join(', ')
  const parts = [broken === 0 ? '' : `${broken} broken reference(s)`, over === '' ? '' : `${over} over cap`].filter(part => part !== '')
  return yield* new FeaturesFailed({
    message: `features:check failed: ${parts.join(', ')}`,
    hint: 'Fix the references listed above (each names its file), then re-run `node --run features:check`.',
  })
}).pipe(
  Effect.tapError(error => (error._tag === 'UsageError' || error._tag === 'FeaturesFailed' ? Console.error(`${error.message}\n\n${error.hint}`) : Effect.void)),
)

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
