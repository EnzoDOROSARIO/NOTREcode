import { describe, expect, it } from '@effect/vitest'
import { ReleaseBinaries } from '../src/checks/release.ts'

/**
 * The verdict of `release/foreign-binaries`, a check that cannot run in `pnpm test`: each foreign release asset has to
 * start and print the version it was built with. The check reads a real command's output, so the fixture here is that
 * output, not the command: plans/17 AS1 stays closed only while a printed version decides the verdict.
 */

describe('the foreign release binary verdict', () => {
  it('fails a binary that prints another version than the package one, naming both and the asset', () => {
    const verdict = ReleaseBinaries.judge({ binary: 'mao-linux-arm64', expected: '0.0.2', printed: 'mao 0.0.1\n' })
    expect(verdict.ok).toBe(false)
    expect(verdict.line).toContain('mao-linux-arm64')
    expect(verdict.line).toContain('mao 0.0.1')
    expect(verdict.line).toContain('0.0.2')
  })

  it('passes the bare label the release workflow smoke-tests', () => {
    const verdict = ReleaseBinaries.judge({ binary: 'mao-darwin-x64', expected: '0.0.2', printed: 'mao 0.0.2\n' })
    expect(verdict.ok).toBe(true)
    expect(verdict.line).toContain('mao 0.0.2')
  })

  it('passes the stamped label a build from a checkout prints, and reads the version out of it', () => {
    const printed = 'mao 0.0.2 (source 2721c4a4f1b9)\n'
    expect(ReleaseBinaries.judge({ binary: 'mao-darwin-x64', expected: '0.0.2', printed }).ok).toBe(true)
    expect(ReleaseBinaries.printedVersion(printed)).toBe('0.0.2')
  })

  it('fails a binary that printed nothing, because it did not start', () => {
    const verdict = ReleaseBinaries.judge({ binary: 'mao-linux-arm64', expected: '0.0.2', printed: '' })
    expect(verdict.ok).toBe(false)
    expect(verdict.line).toContain('did not start')
  })

  it('reads the version the binary embeds out of apps/cli/src/version.ts, and refuses a file without one', () => {
    expect(ReleaseBinaries.versionOf("export const version = '0.0.2'\n")).toBe('0.0.2')
    expect(ReleaseBinaries.versionOf('export const versionLabel = version\n')).toBeUndefined()
  })
})
