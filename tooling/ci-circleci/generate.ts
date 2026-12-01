/**
 * CircleCI runs `.github/workflows/ci.yml` as a GitHub Actions pipeline, but it validates the file before any job starts
 * and rejects what GitHub would evaluate at run time: a `runs-on` that is an expression ("runs-on label … is not
 * supported", every pipeline on 2026-11-29). This derives the file CircleCI reads from `ci.yml`, so the two never drift:
 *
 * 1. every expression-valued `runs-on` becomes `ubuntu-latest`, the label CircleCI runs every job on anyway;
 * 2. a job gated on `needs.changes.outputs.provider == 'github'` is GitHub-only and is dropped;
 * 3. `concurrency`, which CircleCI ignores with a warning, is dropped.
 *
 * It then refuses the constructs CircleCI's feature table marks rejected or not supported
 * (https://circleci.com/docs/guides/orchestrate/use-a-github-actions-workflow-file-as-your-pipeline-configuration/),
 * so a later `ci.yml` change fails `regen` here instead of every CircleCI pipeline.
 *
 * The file lives outside `.github/workflows/`, so GitHub never runs it as a second workflow.
 */
export const circleWorkflowFile = '.circleci/github-actions-ci.yml'
export const sourceWorkflowFile = '.github/workflows/ci.yml'

const supportedLabels = ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04', 'ubuntu-20.04', 'self-hosted']

const banner = [
  `# Generated from ${sourceWorkflowFile} by tooling/ci-circleci for CircleCI's GitHub Actions pipeline. Do not edit:`,
  '# change ci.yml, then run `node --run regen`. plans/work/ci-providers.md says why this copy exists.',
]

/** A key at `indent` with its leading comments and its body: one top-level entry or one job. */
const units = (lines: ReadonlyArray<string>, indent: number) => {
  const pad = ' '.repeat(indent)
  const isComment = (line: string) => line.startsWith(`${pad}#`)
  const isKey = (line: string) => line.startsWith(pad) && /^[A-Za-z]/u.test(line.slice(indent))
  const found: Array<Array<string>> = []
  let current: Array<string> = []
  let comments: Array<string> = []
  for (const line of lines) {
    if (isComment(line)) {
      comments.push(line)
      continue
    }
    if (isKey(line)) {
      if (current.length > 0) found.push(current)
      current = [...comments, line]
      comments = []
      continue
    }
    current.push(...comments, line)
    comments = []
  }
  current.push(...comments)
  if (current.length > 0) found.push(current)
  return found
}

const keyOf = (unit: ReadonlyArray<string>, indent: number) => (unit.find(line => !line.trimStart().startsWith('#')) ?? '').slice(indent).split(':')[0] ?? ''

const isGithubOnly = (job: ReadonlyArray<string>) => job.some(line => /^ {4}if: .*needs\.changes\.outputs\.provider == 'github'/u.test(line))

const literalRunsOn = (line: string) => line.replace(/^(\s+runs-on: )\$\{\{.*\}\}\s*$/u, '$1ubuntu-latest')

const rejectedInputs = /^\s+(overwrite|include-hidden-files|fail-on-cache-miss|lookup-only|enableCrossOsArchive):/u

/** What CircleCI would refuse in the workflow, one line each. */
export const circleProblems = (input: { readonly file: string; readonly text: string; readonly jobs?: ReadonlyArray<string> }) =>
  input.text.split('\n').flatMap((line, index) => {
    const at = `${input.file}:${index + 1}`
    const problems: Array<string> = []
    const runsOn = /^\s+runs-on:\s*(.*)$/u.exec(line)?.[1]?.trim()
    if (runsOn !== undefined && !supportedLabels.includes(runsOn)) problems.push(`${at}: runs-on must be one of ${supportedLabels.join(', ')}, not ${runsOn}`)
    if (/\$\{\{[^}]*\bstrategy\./u.test(line) || /^\s+if: .*\bstrategy\./u.test(line))
      problems.push(`${at}: the strategy context is not populated; use matrix.*`)
    if (/^\s+(- )?if: .*\bsecrets\./u.test(line)) problems.push(`${at}: secrets are not available in if: conditions`)
    if (rejectedInputs.test(line)) problems.push(`${at}: CircleCI rejects the ${line.trim().split(':')[0]} input`)
    if (/^\s+(?:- )?uses: \.\//u.test(line))
      problems.push(`${at}: local actions are resolved before actions/checkout, so a ./ path is never found; inline its steps`)
    if (/^\s+(?:- )?uses: oven-sh\/setup-bun@/u.test(line))
      problems.push(
        `${at}: CircleCI cannot parse oven-sh/setup-bun's action.yml (an input with type:, pipeline #565: field type not found in type action.Input); download the release binary in a run step`,
      )
    if (/^\s+[^#].*\$HOME\/\.local\/bin/u.test(line))
      problems.push(
        `${at}: a CircleCI step cannot write ~/.local/bin (pipeline #565: Permission denied); install into a mktemp -d directory and add it to GITHUB_PATH`,
      )
    if (/^\s+secrets: inherit\b/u.test(line)) problems.push(`${at}: secrets: inherit is not supported; pass secrets explicitly`)
    if (/^\s+(- )?(background|wait|wait-all|cancel|parallel):/u.test(line)) problems.push(`${at}: ${line.trim()} is not implemented`)
    if (/::(set-env|add-path)\b/u.test(line))
      problems.push(`${at}: the ${line.includes('set-env') ? 'set-env' : 'add-path'} command is disabled; write to GITHUB_ENV or GITHUB_PATH`)
    const needs = /^ {4}needs:\s*(.*)$/u.exec(line)?.[1]
    if (needs !== undefined && input.jobs !== undefined) {
      for (const name of needs
        .replace(/[[\]]/gu, '')
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)) {
        if (!input.jobs.includes(name)) problems.push(`${at}: needs ${name}, a GitHub-only job this copy drops`)
      }
    }
    return problems
  })

/** The CircleCI copy of `ci.yml`, and what CircleCI would still refuse in it. */
export const circleWorkflow = (source: string) => {
  const top = units(source.split('\n'), 0).filter(unit => keyOf(unit, 0) !== 'concurrency')
  const kept: Array<string> = []
  const result = top.flatMap(unit => {
    if (keyOf(unit, 0) !== 'jobs') return unit
    const [key = 'jobs:', ...body] = unit.slice(unit.findIndex(line => line.startsWith('jobs:')))
    const jobs = units(body, 2).filter(job => !isGithubOnly(job))
    kept.push(...jobs.map(job => keyOf(job, 2)))
    return [
      ...unit.slice(
        0,
        unit.findIndex(line => line.startsWith('jobs:')),
      ),
      key,
      ...jobs.flat(),
    ]
  })
  const text = [...banner, ...result.map(literalRunsOn)].join('\n')
  return { text, problems: circleProblems({ file: circleWorkflowFile, text, jobs: kept }) }
}
