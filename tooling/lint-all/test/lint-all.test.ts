import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect } from 'effect'
import { expect } from 'vitest'
import { LintAll } from '../main.ts'

/**
 * `node --run lint` was an `&&` chain: the first red step hid every step after it, and one landing line was refused four
 * times in a row at `lint`, once per hidden step (2026-12-13). Every step must run to its end and the summary must name
 * each red one.
 */

const exit = (code: number, text: string) => ['node', '-e', `console.error(${JSON.stringify(text)}); process.exit(${code})`]

it.effect('a red step does not hide the steps after it', () =>
  Effect.gen(function* () {
    const outcomes = yield* LintAll.runAll({
      steps: [
        { name: 'ratchet', command: exit(1, 'over cap: rule-a 3 > 2') },
        { name: 'cycles', command: exit(0, 'no cycle') },
        { name: 'unused', command: exit(1, 'knip: cap exceeded') },
      ],
      concurrency: 2,
    })
    expect(outcomes.map(outcome => [outcome.name, outcome.code, outcome.stderr.trim()])).toEqual([
      ['ratchet', 1, 'over cap: rule-a 3 > 2'],
      ['cycles', 0, 'no cycle'],
      ['unused', 1, 'knip: cap exceeded'],
    ])
    expect(LintAll.summaryLine(outcomes)).toMatch(/^lint: 2 of 3 steps red: ratchet, unused\./u)
  }).pipe(Effect.provide(NodeServices.layer)),
)

it('an all-green run says so', () => {
  expect(LintAll.summaryLine([{ name: 'ratchet', code: 0, millis: 1, stdout: '', stderr: '' }])).toBe('lint: all 1 steps green')
})

it('runs the steps the old chain ran, in its order', () => {
  expect(LintAll.steps.map(step => step.name)).toEqual(['ratchet', 'cycles', 'unused', 'boundaries', 'toolchain-pin', 'plans'])
})

it('`node --run lint` is this runner, not an `&&` chain', async () => {
  const manifest: { readonly scripts: Readonly<Record<string, string>> } = await import('../../../package.json', { with: { type: 'json' } }).then(
    module => module.default,
  )
  expect(manifest.scripts['lint']).toBe('node tooling/lint-all/main.ts')
})
