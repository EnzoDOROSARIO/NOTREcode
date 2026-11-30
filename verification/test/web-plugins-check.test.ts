import { describe, expect, it } from '@effect/vitest'
import { PluginsUnderLoad, webPluginsUnderLoad } from '../src/checks/web-plugins.ts'

/**
 * The failing-first fixtures of plans/17 PI4: the outputs one run of
 * `apps/web/test/plugins.system.test.ts` leaves behind. `Hook timed out in 2000ms` is the line a run prints when the
 * phone pass's config save waits too long (the row's 4-in-10 at load ~17), and a passing run's summary is the other end.
 */
const timingOut = {
  exitCode: 1,
  stdout: [
    ' ❯ apps/web/test/plugins.system.test.ts (1 test | 1 skipped)',
    '   ↓ Settings > Plugins and the first-run screen [skipped]',
    '     ↓ onboarding checklist, plugin list with search and switches, install from a directory',
    'Hook timed out in 2000ms.',
    'This hook timed out after the timeout configured in your vitest config.',
    ' Test Files  1 failed (1)',
    '      Tests  1 skipped (1)',
  ].join('\n'),
  stderr: '',
}

const passing = {
  exitCode: 0,
  stdout: [' ✓ apps/web/test/plugins.system.test.ts (1 test) 41s', ' Test Files  1 passed (1)', '      Tests  1 passed (1)'].join('\n'),
  stderr: '',
}

/** A red run that is not a timeout: the test ran and asserted something wrong. */
const failing = {
  exitCode: 1,
  stdout: [' ❯ apps/web/test/plugins.system.test.ts (1 test | 1 failed)', ' Test Files  1 failed (1)', '      Tests  1 failed (1)'].join('\n'),
  stderr: 'AssertionError: expected the greeter in the list',
}

const outcomes = (...runs: ReadonlyArray<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>) =>
  runs.map(run => PluginsUnderLoad.outcome(run))

describe('plugins under load', () => {
  it('reads a hook timeout as one timeout, and a green run as none', () => {
    expect(PluginsUnderLoad.outcome(timingOut).timedOut).toBe(true)
    expect(PluginsUnderLoad.outcome(passing).timedOut).toBe(false)
    expect(PluginsUnderLoad.outcome(failing).timedOut).toBe(false)
  })

  it('fails 2 timeouts in 20 runs, and says the rate', () => {
    const verdict = PluginsUnderLoad.judge([
      ...outcomes(passing, passing, passing, passing, passing, passing, passing, passing, passing, passing),
      ...outcomes(passing, passing, passing, passing, passing, passing, passing, passing),
      ...outcomes(timingOut, timingOut),
    ])
    expect(verdict.runs).toBe(20)
    expect(verdict.timeouts).toBe(2)
    expect(verdict.ok).toBe(false)
    expect(verdict.rate).toBe('2/20 (10%)')
    expect(verdict.line).toContain('2/20')
    expect(verdict.line).toContain('above 1/20')
  })

  it('passes 1 timeout in 20: the bound is above one, not at it', () => {
    const verdict = PluginsUnderLoad.judge([
      ...outcomes(passing, passing, passing, passing, passing, passing, passing, passing, passing, passing),
      ...outcomes(passing, passing, passing, passing, passing, passing, passing, passing, passing),
      ...outcomes(timingOut),
    ])
    expect(verdict.timeouts).toBe(1)
    expect(verdict.ok).toBe(true)
    expect(verdict.line).toContain('1/20')
  })

  it('passes 20 green runs at 0/20', () => {
    const verdict = PluginsUnderLoad.judge(outcomes(...Array.from({ length: 20 }, () => passing)))
    expect(verdict).toMatchObject({ runs: 20, timeouts: 0, failures: 0, ok: true, rate: '0/20 (0%)' })
  })

  it('fails a run that broke without timing out, and never counts it as a timeout', () => {
    const verdict = PluginsUnderLoad.judge([
      ...outcomes(passing, passing, passing, passing, passing, passing, passing, passing, passing, passing),
      ...outcomes(passing, passing, passing, passing, passing, passing, passing, passing),
      ...outcomes(failing, passing),
    ])
    expect(verdict).toMatchObject({ timeouts: 0, failures: 1, ok: false })
    expect(verdict.line).toContain('1 run(s) failed without timing out')
  })

  it('declares the check plans/17 PI4 closes: 20 runs under load, machine cost, the row it answers', () => {
    expect(webPluginsUnderLoad).toMatchObject({ id: 'web/plugins-under-load', cost: 'machine', slow: true, ledger: 'PI4' })
    expect(webPluginsUnderLoad.requires.binaries).toEqual(['comma', 'nproc', 'pnpm'])
    expect(PluginsUnderLoad.runs).toBe(20)
    expect(PluginsUnderLoad.allowedTimeouts).toBe(1)
  })

  it('counts one timed-out run once, however often its output says so', () => {
    const repeated = { exitCode: 1, stdout: [timingOut.stdout, timingOut.stdout].join(' '), stderr: '' }
    expect(PluginsUnderLoad.outcome(repeated).timedOut).toBe(true)
    expect(PluginsUnderLoad.judge(outcomes(repeated, repeated)).timeouts).toBe(2)
  })
})
