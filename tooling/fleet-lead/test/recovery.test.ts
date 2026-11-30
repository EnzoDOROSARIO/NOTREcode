import { describe, expect, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { planRescue, renderKeepAlive } from '../recovery.ts'

const host = { name: 'one', transport: 'local' as const, repo: '/repo', worktrees: '/work', logs: '/logs', sessions: 1 }
const pinned = '0b6c5a94d3f2e1a8c7b60d5e4f3a2b1c0d9e8f7a'

describe('recovery plans', () => {
  it('plans preservation only and blocks resumption against the pinned commit', () => {
    const plan = planRescue({ source: host, worktree: '/work/a b', patch: '/tmp/a.patch', branch: 'rescue-1', revision: pinned })
    expect(plan.base).toBe(pinned)
    expect(plan.commands.map(step => step.host)).toEqual(['one', 'one'])
    expect(plan.commands[0]?.stdoutFile).toBe('/tmp/a.patch')
    expect(plan.commands[0]?.args).toEqual(['-C', '/work/a b', 'diff', '--binary', pinned])
    expect(plan.commands[1]?.args).toEqual(['-C', '/work/a b', 'branch', 'rescue-1', pinned])
    expect(plan.blocked.join(' ')).toContain('untracked')
    expect(plan.blocked.join(' ')).toContain('before resuming')
    expect(() => planRescue({ source: host, worktree: '/x', patch: '/p', branch: '-bad', revision: pinned })).toThrow()
  })

  it('refuses a symbolic revision instead of planning a moving base', () => {
    for (const revision of ['HEAD', 'main', 'refs/heads/main', 'HEAD~1', '@', 'tooling', 'main^{commit}', '']) {
      expect(() => planRescue({ source: host, worktree: '/x', patch: '/p', branch: 'rescue-1', revision })).toThrow()
    }
  })

  it.effect('applying the patch onto the pinned rescue branch reproduces the tracked tree', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = yield* fs.makeTempDirectoryScoped()
      const source = path.join(root, 'src')
      const restored = path.join(root, 'restored')
      const patchFile = path.join(root, 'tracked.patch')
      yield* fs.makeDirectory(source)

      // A fixed identity and no signing, so the plan runs the same on any host and never waits on a key.
      const config = ['-c', 'user.name=Probe', '-c', 'user.email=probe@example.invalid', '-c', 'commit.gpgsign=false']
      const git = (cwd: string, args: readonly string[]) => spawner.exitCode(ChildProcess.make('git', [...config, '-C', cwd, ...args], { stdin: 'ignore' }))
      const read = (cwd: string, args: readonly string[]) => spawner.string(ChildProcess.make('git', [...config, '-C', cwd, ...args], { stdin: 'ignore' }))
      const write = (name: string, body: string) => fs.writeFileString(path.join(source, name), body)
      const readBack = (dir: string, name: string) => fs.readFileString(path.join(dir, name))

      yield* git(source, ['init', '-q', '-b', 'main'])
      yield* write('app.txt', 'alpha\nbeta\n')
      yield* git(source, ['add', 'app.txt'])
      yield* git(source, ['commit', '-q', '-m', 'pinned'])
      const base = (yield* read(source, ['rev-parse', 'HEAD'])).trim()

      // The source moves on: one committed descendant plus one dirty tracked edit, which is what a rescue finds.
      yield* write('app.txt', 'alpha\nbeta\ngamma\n')
      yield* write('notes.txt', 'committed after the pin\n')
      yield* git(source, ['add', '-A'])
      yield* git(source, ['commit', '-q', '-m', 'descendant'])
      yield* write('app.txt', 'alpha\nbeta\ngamma\ndelta\n')
      yield* write('untracked.txt', 'never in the patch\n')

      const plan = planRescue({ source: host, worktree: source, patch: patchFile, branch: 'rescue-1', revision: base })
      expect(plan.base).toBe(base)
      expect(plan.commands[0]?.args).toEqual(['-C', source, 'diff', '--binary', base])
      expect(plan.commands[1]?.args).toEqual(['-C', source, 'branch', 'rescue-1', base])

      // Execute the planned argv as given, no shell, the way a host would.
      const [diff, branch] = plan.commands
      const patch = yield* spawner.string(ChildProcess.make(diff!.program, [...diff!.args], { stdin: 'ignore' }))
      yield* fs.writeFileString(diff!.stdoutFile!, patch)
      expect(yield* spawner.exitCode(ChildProcess.make(branch!.program, [...branch!.args], { stdin: 'ignore' }))).toBe(0)

      // The branch sits on the pinned commit, so the patch base and the branch base are one revision.
      expect((yield* read(source, ['rev-parse', 'rescue-1'])).trim()).toBe(base)
      expect(patch).toContain('delta')
      expect(patch).toContain('committed after the pin')
      expect(patch).not.toContain('untracked.txt')

      yield* git(source, ['worktree', 'add', '-q', restored, 'rescue-1'])
      expect(yield* readBack(restored, 'app.txt')).toBe('alpha\nbeta\n')
      expect(yield* fs.exists(path.join(restored, 'notes.txt'))).toBe(false)

      expect(yield* git(restored, ['apply', patchFile])).toBe(0)
      expect(yield* readBack(restored, 'app.txt')).toBe(yield* readBack(source, 'app.txt'))
      expect(yield* readBack(restored, 'notes.txt')).toBe(yield* readBack(source, 'notes.txt'))
      // Untracked files stay a separate step, as the plan says.
      expect(yield* fs.exists(path.join(restored, 'untracked.txt'))).toBe(false)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a symbolic revision with no action executed', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const root = yield* fs.makeTempDirectoryScoped()
      const source = path.join(root, 'src')
      const patchFile = path.join(root, 'tracked.patch')
      yield* fs.makeDirectory(source)
      const config = ['-c', 'user.name=Probe', '-c', 'user.email=probe@example.invalid', '-c', 'commit.gpgsign=false']
      const git = (args: readonly string[]) => spawner.exitCode(ChildProcess.make('git', [...config, '-C', source, ...args], { stdin: 'ignore' }))
      yield* git(['init', '-q', '-b', 'main'])
      yield* fs.writeFileString(path.join(source, 'app.txt'), 'alpha\n')
      yield* git(['add', 'app.txt'])
      yield* git(['commit', '-q', '-m', 'pinned'])
      yield* fs.writeFileString(path.join(source, 'app.txt'), 'alpha\nbeta\n')

      for (const revision of ['HEAD', 'main', 'refs/heads/main', 'HEAD~1', '@', 'HEAD^{commit}', 'not-a-commit']) {
        expect(() => planRescue({ source: host, worktree: source, patch: patchFile, branch: 'rescue-2', revision })).toThrow(/pinned commit/)
      }

      // Nothing ran: no branch, no patch, the worktree's HEAD and dirty edit untouched.
      expect(yield* git(['rev-parse', '--verify', 'refs/heads/rescue-2'])).not.toBe(0)
      expect(yield* fs.exists(patchFile)).toBe(false)
      expect((yield* spawner.string(ChildProcess.make('git', [...config, '-C', source, 'status', '--porcelain'], { stdin: 'ignore' }))).trim()).toBe(
        'M app.txt',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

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
