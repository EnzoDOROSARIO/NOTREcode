import { Console, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { OxlintReport } from '../oxlint-report/report.ts'
import { WorkspaceGraph } from '../workspace-cycles/cycles.ts'
import { KnipCaps } from './caps.ts'
import { KnipFindings } from './findings.ts'
import { cacheKeyOf, type WorkspaceLayoutEntry } from './layout-key.ts'

class KnipGateFailed extends Schema.TaggedError<KnipGateFailed>()('KnipGateFailed', {
  message: Schema.String,
  hint: Schema.String,
  /** `file:line message` of every finding in a workspace and kind above its cap. */
  findings: Schema.Array(Schema.String),
}) {}

const runKnip = Effect.fn('knip run')(function* (input: { readonly root: string; readonly knip: string; readonly cacheLocation: string }) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      input.knip,
      [
        '--reporter',
        'json',
        '--no-progress',
        '--no-exit-code',
        '--no-config-hints',
        '--include-entry-exports',
        '--cache',
        '--cache-location',
        input.cacheLocation,
      ],
      {
        cwd: input.root,
      },
    ),
  )
  const [stdout, stderr] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
    { concurrency: 'unbounded' },
  )

  return { stdout, stderr }
}, Effect.scoped)

/**
 * Runs knip over `root` and holds each workspace's count of each issue kind (`packages/sdk exports`) to its cap in
 * `capsPath`; a kind with no cap has cap 0. `write` lowers the caps to the current counts, never raises them.
 */
const check = Effect.fn('knip gate check')(function* (input: {
  readonly root: string
  readonly capsPath: string
  readonly knip: string
  readonly write: boolean
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // knip's cache is a function of the workspace layout, not only of file contents (layout-key.ts): a package that moved
  // gets a fresh cache instead of a warm one still naming its old directory.
  const layout: ReadonlyArray<WorkspaceLayoutEntry> = (yield* WorkspaceGraph.load(input.root)).map(manifest => ({
    directory: path.relative(input.root, manifest.directory).split(path.sep).join('/'),
    name: manifest.name,
  }))
  const cacheLocation = path.join(input.root, 'node_modules/.cache', `knip-${cacheKeyOf(layout)}`)
  // One cache per checkout: a previous layout's cache is dead weight (tens of MB) once its layout is gone.
  const cacheRoot = path.join(input.root, 'node_modules/.cache')
  const keep = path.basename(cacheLocation)
  const stale = (yield* fs.exists(cacheRoot)) ? (yield* fs.readDirectory(cacheRoot)).filter(entry => entry.startsWith('knip-') && entry !== keep) : []
  yield* Effect.forEach(stale, entry => fs.remove(path.join(cacheRoot, entry), { recursive: true }).pipe(Effect.orElseSucceed(() => undefined)))
  const output = yield* runKnip({ root: input.root, knip: input.knip, cacheLocation })
  const report = yield* Schema.decodeUnknownEffect(KnipFindings.reportFromJson)(output.stdout).pipe(
    Effect.mapError(
      error =>
        new KnipGateFailed({
          message: `knip did not print a JSON report: ${error.message} ${output.stderr.trim()}`.trim(),
          hint: 'Run `pnpm exec knip` to see its own error (a broken knip.jsonc, or a plugin config it cannot load).',
          findings: [],
        }),
    ),
  )
  const workspaces = layout.map(entry => entry.directory)
  const diagnostics = KnipFindings.of({ report, workspaces })
  const capsExist = yield* fs.exists(input.capsPath)
  const caps = capsExist ? yield* Schema.decodeUnknownEffect(KnipCaps.fromJson)(yield* fs.readFileString(input.capsPath)) : {}
  const verdict = KnipCaps.judge({ diagnostics, caps })

  if (input.write) {
    yield* fs.writeFileString(input.capsPath, `${JSON.stringify(KnipCaps.lowered({ caps, counts: verdict.counts }), null, 2)}\n`)
    yield* Console.log(`Lowered ${verdict.slack.length} knip cap(s) in ${path.relative(input.root, input.capsPath)}.`)
  }
  if (verdict.overruns.length > 0) {
    const findings = verdict.overruns.flatMap(overrun => [
      `over cap: ${overrun.rule} ${overrun.count} > ${overrun.cap}`,
      ...OxlintReport.findingsOf({ diagnostics, rule: overrun.rule }).map(line => `  ${line}`),
    ])
    return yield* new KnipGateFailed({
      message: `${verdict.overruns.length} workspace issue kind(s) above their knip cap.`,
      hint: 'Delete the unused file, export, type or dependency listed above (each names its file and line), or declare the file as an entry in knip.jsonc when something launches it by path. Never raise a cap to pass: lower it with `node tooling/knip/main.ts --write` after removing findings.',
      findings,
    })
  }

  return { total: diagnostics.length, counts: verdict.counts, lowerable: verdict.slack.length }
})

export class KnipGate {
  static readonly check = check
}
