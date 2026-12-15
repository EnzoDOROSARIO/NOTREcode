import { Effect, FileSystem, Path } from 'effect'
import type { Status } from './check.ts'

export interface ReportedCheck {
  readonly id: string
  readonly title: string
  readonly cost: string
  readonly ledger: string
  readonly status: Status
  readonly detail: string
  readonly evidence?: string
  readonly durationMs: number
}

export interface Report {
  readonly startedAt: string
  readonly finishedAt: string
  readonly platform: string
  readonly node: string
  readonly repoRoot: string
  readonly checks: ReadonlyArray<ReportedCheck>
  readonly summary: { readonly passed: number; readonly failed: number; readonly skipped: number }
}

export interface WriteOptions {
  readonly directory: string
  readonly report: Report
}

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ')
const code = (text: string) => `\`${cell(text)}\``

/** The run's records: the JSON a machine reads and the markdown a person skims. */
export class Reports {
  static summarize(checks: ReadonlyArray<ReportedCheck>): Report['summary'] {
    return {
      passed: checks.filter(check => check.status === 'passed').length,
      failed: checks.filter(check => check.status === 'failed').length,
      skipped: checks.filter(check => check.status === 'skipped').length,
    }
  }

  /** The markdown summary: the table a person skims, then the evidence and skip reasons that a table cannot hold. */
  static toMarkdown(report: Report): string {
    const lines = [
      `# Verification run ${report.startedAt}`,
      '',
      `${report.platform} · node ${report.node} · ${report.checks.length} checks: ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped.`,
      '',
      '| Check | Status | Cost | Ledger | Detail |',
      '| ----- | ------ | ---- | ------ | ------ |',
      ...report.checks.map(check => `| ${code(check.id)} | ${check.status} | ${check.cost} | ${cell(check.ledger)} | ${cell(check.detail)} |`),
      '',
    ]
    const evidence = report.checks.filter(check => check.evidence !== undefined)
    if (evidence.length > 0) {
      lines.push('## Evidence', '')
      for (const check of evidence) lines.push(`### ${check.id}`, '', '```', check.evidence ?? '', '```', '')
    }
    const skipped = report.checks.filter(check => check.status === 'skipped')
    if (skipped.length > 0) {
      lines.push('## Skipped, and why', '')
      for (const check of skipped) lines.push(`- ${code(check.id)}: ${cell(check.detail)}`)
      lines.push('', 'A skipped check is not evidence: it goes back to `plans/17-verification-debt.md` until a machine with the requirement runs it.')
    }
    return `${lines.join('\n')}\n`
  }

  /** Writes `<date>.json` and `<date>.md` into `directory`, returning both paths. A second run in a day replaces the day's files. */
  static write(options: WriteOptions) {
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(options.directory, { recursive: true })
      const date = options.report.startedAt.slice(0, 10)
      const jsonPath = path.join(options.directory, `${date}.json`)
      const markdownPath = path.join(options.directory, `${date}.md`)
      yield* fs.writeFileString(jsonPath, `${JSON.stringify(options.report, null, 2)}\n`)
      yield* fs.writeFileString(markdownPath, Reports.toMarkdown(options.report))

      return { jsonPath, markdownPath }
    })
  }
}
