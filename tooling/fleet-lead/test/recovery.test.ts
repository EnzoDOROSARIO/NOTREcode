import { describe, expect, it } from 'vitest'
import { planRescue, renderKeepAlive } from '../recovery.ts'

const host = { name: 'one', transport: 'local' as const, repo: '/repo', worktrees: '/work', logs: '/logs', sessions: 1 }

describe('recovery plans', () => {
  it('plans preservation only and blocks resumption', () => {
    const plan = planRescue({ source: host, worktree: '/work/a b', patch: '/tmp/a.patch', branch: 'rescue-1', revision: 'abc123' })
    expect(plan.commands.map(step => step.host)).toEqual(['one', 'one'])
    expect(plan.commands[0]?.stdoutFile).toBe('/tmp/a.patch')
    expect(plan.commands[0]?.args).toEqual(['-C', '/work/a b', 'diff', '--binary', 'HEAD'])
    expect(plan.blocked.join(' ')).toContain('untracked')
    expect(plan.blocked.join(' ')).toContain('before resuming')
    expect(() => planRescue({ source: host, worktree: '/x', patch: '/p', branch: '-bad', revision: 'abc' })).toThrow()
  })
  it('renders escaped launchd arguments and durable supervision', () => {
    const plist = renderKeepAlive({
      label: 'dev.test.fleet',
      program: '/bin/run',
      args: ['a&b'],
      workingDirectory: '/work',
      stdout: '/log/out',
      stderr: '/log/err',
    })
    expect(plist).toContain('<string>a&amp;b</string>')
    expect(plist).toContain('<key>KeepAlive</key><true/>')
    expect(plist).toContain('<key>RunAtLoad</key><true/>')
  })
})
