import { describe, expect, it } from '@effect/vitest'
import { X64Fallback } from '../src/checks/assist-x64.ts'
import { ReleaseBinaries } from '../src/checks/release.ts'

/**
 * The verdicts of two checks that cannot run in `pnpm test`: `release/foreign-binaries` (each foreign release asset starts
 * and prints the version it was built with) and `assist/x64-fallback` (the help session, the invite flow and the iroh
 * fallback on an x64 Node under Rosetta). Both read a real command's output, so the fixture here is that output, not the
 * command: plans/17 AS1 and AS4 stay closed only while a printed version and a suite's tail decide the verdict.
 */

describe('the foreign release binary verdict', () => {
  it('fails a binary that prints another version than the package one, naming both and the asset', () => {
    const verdict = ReleaseBinaries.judge({ binary: 'notre-linux-arm64', expected: '0.0.2', printed: 'notre 0.0.1\n' })
    expect(verdict.ok).toBe(false)
    expect(verdict.line).toContain('notre-linux-arm64')
    expect(verdict.line).toContain('notre 0.0.1')
    expect(verdict.line).toContain('0.0.2')
  })

  it('passes the bare label the release workflow smoke-tests', () => {
    const verdict = ReleaseBinaries.judge({ binary: 'notre-darwin-x64', expected: '0.0.2', printed: 'notre 0.0.2\n' })
    expect(verdict.ok).toBe(true)
    expect(verdict.line).toContain('notre 0.0.2')
  })

  it('passes the stamped label a build from a checkout prints, and reads the version out of it', () => {
    const printed = 'notre 0.0.2 (source 2721c4a4f1b9)\n'
    expect(ReleaseBinaries.judge({ binary: 'notre-darwin-x64', expected: '0.0.2', printed }).ok).toBe(true)
    expect(ReleaseBinaries.printedVersion(printed)).toBe('0.0.2')
  })

  it('fails a binary that printed nothing, because it did not start', () => {
    const verdict = ReleaseBinaries.judge({ binary: 'notre-linux-arm64', expected: '0.0.2', printed: '' })
    expect(verdict.ok).toBe(false)
    expect(verdict.line).toContain('did not start')
  })

  it('reads the version the binary embeds out of apps/cli/src/version.ts, and refuses a file without one', () => {
    expect(ReleaseBinaries.versionOf("export const version = '0.0.2'\n")).toBe('0.0.2')
    expect(ReleaseBinaries.versionOf('export const versionLabel = version\n')).toBeUndefined()
  })
})

describe('the x64 fallback verdict', () => {
  it('fails a run that reports a failing test, naming the counts', () => {
    const verdict = X64Fallback.judge({ passed: 1, failed: 2 })
    expect(verdict.ok).toBe(false)
    expect(verdict.line).toContain('2')
  })

  it('passes a run whose session and carrier files all passed', () => {
    const verdict = X64Fallback.judge({ passed: 27, failed: 0 })
    expect(verdict.ok).toBe(true)
    expect(verdict.line).toContain('27')
  })

  it('reads the counts out of the tail vitest prints, and refuses a tail that carries none', () => {
    expect(X64Fallback.counts('Test Files  3 passed (3)\n     Tests  27 passed (27)')).toEqual({ passed: 27, failed: 0 })
    expect(X64Fallback.counts('Tests  25 passed | 2 failed (27)')).toEqual({ passed: 25, failed: 2 })
    expect(X64Fallback.counts('node: command not found')).toBeUndefined()
  })

  it('skips rather than passing when fnm ran an arm64 Node, since the Intel path is the claim', () => {
    expect(X64Fallback.archOf('arm64\n')).toBe('arm64')
    expect(X64Fallback.archOf('x64')).toBe('x64')
    expect(X64Fallback.archOf('')).toBeUndefined()
  })
})
