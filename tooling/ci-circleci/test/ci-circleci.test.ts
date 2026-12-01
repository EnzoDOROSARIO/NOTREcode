import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { circleProblems, circleWorkflow, circleWorkflowFile, sourceWorkflowFile } from '../generate.ts'

/**
 * CircleCI validates the GitHub Actions file before running it, and every pipeline on 2026-11-29 failed with
 * `job cancel-siblings: invalid workflow: runs-on label "${{ … }}" is not supported`. These hold the derived copy to what
 * CircleCI accepts and to the committed file, and the checker to the constructs CircleCI documents as rejected.
 */
const root = new URL('../../../', import.meta.url).pathname

describe('the CircleCI copy of ci.yml', () => {
  it.effect('reproduces the rejection on ci.yml itself and clears it in the copy, which matches the committed file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const source = yield* fs.readFileString(`${root}${sourceWorkflowFile}`)
      const raw = circleProblems({ file: sourceWorkflowFile, text: source })
      assert.isTrue(raw.some(problem => problem.includes('runs-on must be one of ubuntu-latest') && problem.includes('needs.changes.outputs.runner')))
      const copy = circleWorkflow(source)
      assert.deepStrictEqual(copy.problems, [])
      assert.notInclude(copy.text, 'cancel-siblings:')
      assert.notInclude(copy.text, '\nconcurrency:')
      assert.include(copy.text, '\n  changes:\n')
      assert.include(copy.text, '\n  checks:\n')
      assert.strictEqual(yield* fs.readFileString(`${root}${circleWorkflowFile}`), copy.text, 'run node --run regen -- --only ci-circleci')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('refuses a local action, which CircleCI looks up before checkout', () => {
    const problems = circleProblems({
      file: sourceWorkflowFile,
      text: ['jobs:', '  checks:', '    steps:', '      - name: Install dependencies', '        uses: ./.github/actions/install-deps', ''].join('\n'),
    })
    assert.deepStrictEqual(
      problems.map(problem => problem.slice(problem.indexOf(': ') + 2)),
      ['local actions are resolved before actions/checkout, so a ./ path is never found; inline its steps'],
    )
  })

  it('refuses an install into ~/.local/bin, which a CircleCI step cannot write', () => {
    const problems = circleProblems({
      file: sourceWorkflowFile,
      text: ['jobs:', '  unit:', '    steps:', '      - run: |', '          install -m 755 "$work/jj" "$HOME/.local/bin/jj"', ''].join('\n'),
    })
    assert.deepStrictEqual(
      problems.map(problem => problem.slice(problem.indexOf(': ') + 2)),
      ['a CircleCI step cannot write ~/.local/bin (pipeline #565: Permission denied); install into a mktemp -d directory and add it to GITHUB_PATH'],
    )
  })

  it('refuses oven-sh/setup-bun, whose action.yml CircleCI cannot parse', () => {
    const problems = circleProblems({
      file: sourceWorkflowFile,
      text: ['jobs:', '  system:', '    steps:', '      - name: Set up Bun', '        uses: oven-sh/setup-bun@v2', ''].join('\n'),
    })
    assert.deepStrictEqual(
      problems.map(problem => problem.slice(problem.indexOf(': ') + 2)),
      [
        "CircleCI cannot parse oven-sh/setup-bun's action.yml (an input with type:, pipeline #565: field type not found in type action.Input); download the release binary in a run step",
      ],
    )
  })

  it.effect('keeps every workflow step on a public action or a run step, never a local ./ action', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const source = yield* fs.readFileString(`${root}${sourceWorkflowFile}`)
      assert.deepStrictEqual(
        circleProblems({ file: sourceWorkflowFile, text: source }).filter(problem => problem.includes('local action')),
        [],
        'a local action fails every CircleCI job in its pre-step phase (pipeline #558)',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('drops a GitHub-only job and refuses what CircleCI rejects, naming the line', () => {
    const source = [
      'name: ci',
      'on:',
      '  push:',
      'concurrency:',
      '  group: x',
      'jobs:',
      '  changes:',
      '    runs-on: ${{ vars.CI_RUNNER }}',
      '  # GitHub only',
      '  cancel-siblings:',
      "    if: failure() && needs.changes.outputs.provider == 'github'",
      '    runs-on: ubuntu-latest',
      '  checks:',
      '    needs: [changes, cancel-siblings]',
      '    runs-on: macos-14',
      '    if: secrets.TOKEN != ""',
      '    steps:',
      '      - uses: actions/cache@v4',
      '        with:',
      '          fail-on-cache-miss: true',
      '      - run: echo "::add-path::/x"',
      '',
    ].join('\n')
    const copy = circleWorkflow(source)
    assert.notInclude(copy.text, 'GitHub only')
    assert.include(copy.text, '  changes:\n    runs-on: ubuntu-latest\n')
    assert.deepStrictEqual(
      copy.problems.map(problem => problem.slice(problem.indexOf(': ') + 2)),
      [
        'needs cancel-siblings, a GitHub-only job this copy drops',
        'runs-on must be one of ubuntu-latest, ubuntu-24.04, ubuntu-22.04, ubuntu-20.04, self-hosted, not macos-14',
        'secrets are not available in if: conditions',
        'CircleCI rejects the fail-on-cache-miss input',
        'the add-path command is disabled; write to GITHUB_ENV or GITHUB_PATH',
      ],
    )
  })
})
