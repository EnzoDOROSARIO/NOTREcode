import { describe, expect, it } from '@effect/vitest'
import { NetworkIsolation } from '../src/checks/codemode.ts'

/**
 * The E1 verdict, decided from fixture stdout: the recorded outputs of `plugins/codemode`'s frozen network probe on the
 * two platforms whose sandbox the check can prove. A check that reads a denial out of the wrong platform's output, or
 * out of "reached", is how a periodic check quietly passes without proving anything.
 */
const control = 'code: ECONNREFUSED\n'
const linuxDenied = 'code: ENETUNREACH\n'
const darwinDenied = 'code: EPERM\n'

describe('codemode network-isolation verdict', () => {
  it('passes the control run when the closed port refuses the connect', () => {
    const verdict = NetworkIsolation.verdict({ platform: 'linux', sandboxed: false, stdout: control })
    expect(verdict.ok).toBe(true)
    expect(verdict.code).toBe('ECONNREFUSED')
  })

  it('passes a Linux namespace that has no route, and one that is denied at the socket', () => {
    expect(NetworkIsolation.verdict({ platform: 'linux', sandboxed: true, stdout: linuxDenied }).ok).toBe(true)
    expect(NetworkIsolation.verdict({ platform: 'linux', sandboxed: true, stdout: darwinDenied }).ok).toBe(true)
  })

  it('passes the macOS sandbox denial', () => {
    expect(NetworkIsolation.verdict({ platform: 'darwin', sandboxed: true, stdout: darwinDenied }).ok).toBe(true)
  })

  it('fails a sandboxed run that reached the connect anyway, naming what it got and what it wanted', () => {
    const verdict = NetworkIsolation.verdict({ platform: 'linux', sandboxed: true, stdout: control })
    expect(verdict.ok).toBe(false)
    expect(verdict.line).toContain('ECONNREFUSED')
    expect(verdict.line).toContain('ENETUNREACH')
  })

  it("fails a denial from the other platform's sandbox: each branch proves its own", () => {
    expect(NetworkIsolation.verdict({ platform: 'darwin', sandboxed: true, stdout: linuxDenied }).ok).toBe(false)
    expect(NetworkIsolation.verdict({ platform: 'linux', sandboxed: false, stdout: linuxDenied }).ok).toBe(false)
  })

  it('fails a probe that reached the port, and says the code line is what it wanted', () => {
    const verdict = NetworkIsolation.verdict({ platform: 'darwin', sandboxed: true, stdout: 'reached\n' })
    expect(verdict.ok).toBe(false)
    expect(verdict.code).toBeUndefined()
    expect(verdict.line).toContain('no error code')
  })

  it('reads the code out of a probe that printed more than one line', () => {
    expect(NetworkIsolation.codeOf('some warning\ncode: EPERM\n')).toBe('EPERM')
  })
})
