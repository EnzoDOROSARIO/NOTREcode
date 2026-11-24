import { type SourceScan, watchtowerDiff, watchtowerReport, watchtowerScan } from '@maocode/watchtower/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** The model summary (`summarize.enabled`) calls `models.invoke`, so a scan boots the models built-in beside watchtower. */
const scanProfile = { capabilities: ['watchtower', 'models'] } as const
const watchtowerProfile = { capabilities: ['watchtower'] } as const

const scanLine = (source: SourceScan) => {
  const head = source.head === null ? 'no git head' : source.head.slice(0, 12)
  const features = `+${source.featuresAdded.length}/-${source.featuresRemoved.length} features`
  return `${source.sourceId}\t${head}\t${source.commits.length} new commit(s)\t${features}\t${source.signalCount} signals`
}

/** Scans the watched projects (git fetch unless `--offline`) and prints what changed per project since the last scan. */
const scan = (options: { readonly sources: ReadonlyArray<string>; readonly offline: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel
          .invoke(watchtowerScan, {
            ...(options.sources.length === 0 ? {} : { sources: options.sources }),
            ...(options.offline ? { offline: true } : {}),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(`scan ${result.scanId}`)
            for (const source of result.sources) {
              yield* out.line(scanLine(source))
              for (const feature of source.featuresAdded) yield* out.line(`  + ${feature}`)
              for (const feature of source.featuresRemoved) yield* out.line(`  - ${feature}`)
            }
          }),
        )
        for (const source of result.sources) for (const warning of source.warnings) yield* out.status(`${source.sourceId}: ${warning}`)
      }),
    scanProfile,
  )

/** Renders the comparison report from the current feature map; Markdown on stdout, or written to `--write <path>`. */
const report = (options: { readonly write: string | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel
          .invoke(watchtowerReport, options.write === undefined ? {} : { writeTo: options.write })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          result.written === null ? out.write(result.markdown.endsWith('\n') ? result.markdown : `${result.markdown}\n`) : out.line(result.written),
        )
        yield* out.status(`report ${result.reportId} recorded; \`mao watchtower diff\` compares the next scans against it.`)
      }),
    watchtowerProfile,
  )

/** What changed since the last recorded report: commits and features per project, and feature-map status changes. */
const diff = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(watchtowerDiff, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(
              result.sinceReportId === null ? 'no report recorded yet: everything scanned counts as new.' : `since report ${result.sinceReportId}`,
            )
            for (const source of result.sources) {
              yield* out.line(
                `${source.sourceId}\t${source.commits.length} commit(s)\t+${source.featuresAdded.length}/-${source.featuresRemoved.length} features`,
              )
              for (const commit of source.commits.slice(0, 5)) yield* out.line(`  ${commit.hash.slice(0, 12)} ${commit.subject}`)
            }
            for (const change of result.statusChanges) yield* out.line(`${change.featureId}\t${change.projectId}\t${change.before} → ${change.after}`)
          }),
        )
      }),
    watchtowerProfile,
  )

/** The watchtower commands, grouped so the module has one export. */
export const watchtower = { scan, report, diff }
