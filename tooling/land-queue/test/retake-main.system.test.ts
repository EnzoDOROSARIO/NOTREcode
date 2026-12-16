import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `retake-main.ts`: after a push, main retakes the capture groups captures:check calls stale and pushes them as one
 * follow-up commit, so a line never retakes or refuses for a capture (capture-conflict-stub.sh drops its stamps). Runs
 * the real tool on a scratch origin, with node and pnpm answering captures:check and the retake commands.
 */

interface ExecResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

interface ExecOptions {
  readonly cwd?: string
  readonly env?: Record<string, string>
}

const exec = (command: string, args: ReadonlyArray<string>, options: ExecOptions = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            extendEnv: true,
            stdin: 'ignore',
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
          { concurrency: 'unbounded' },
        )

        return { code: Number(exitCode), stdout, stderr } satisfies ExecResult
      }),
    ).pipe(Effect.orElseSucceed((): ExecResult => ({ code: 127, stdout: '', stderr: '' })))
  })

const rootOf = (path: Path.Path) => path.resolve(import.meta.dirname, '..', '..', '..')

describe('retake-main', () => {
  it.effect('retakes a stale group and pushes it as one commit, keeping only the captures', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = rootOf(path)
      const t = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-retake-main-' })
      const gitEnv = {
        HOME: t,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      }
      const git = (cwd: string, args: ReadonlyArray<string>) => exec('git', args, { cwd, env: gitEnv })
      const expectGit = (cwd: string, args: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const result = yield* git(cwd, args)
          if (result.code !== 0) {
            return yield* Effect.die(new Error(`git ${args.join(' ')} failed (${String(result.code)}): ${result.stderr}`))
          }

          return result
        })

      const origin = path.join(t, 'origin.git')
      const dev = path.join(t, 'dev')
      const wt = path.join(t, 'wt')
      const state = path.join(t, 'state')
      const bin = path.join(t, 'bin')
      const stale = path.join(t, 'stale')
      const broken = path.join(t, 'broken')
      const retook = path.join(t, 'retook')

      yield* expectGit(t, ['init', '-q', '--bare', origin])
      yield* fs.makeDirectory(dev)
      yield* expectGit(dev, ['init', '-q', '-b', 'main'])
      yield* expectGit(dev, ['remote', 'add', 'origin', origin])

      const captureStamps = 'apps/web/artifacts/capture-stamps'
      yield* fs.makeDirectory(path.join(dev, captureStamps), { recursive: true })
      yield* fs.makeDirectory(path.join(dev, 'apps/web/artifacts/generated'), { recursive: true })
      yield* fs.makeDirectory(path.join(dev, 'tooling/land-line'), { recursive: true })
      yield* fs.makeDirectory(path.join(dev, 'verification/features'), { recursive: true })
      const classifyTs = path.join(root, 'tooling/land-line/classify.ts')
      const typedClassify = yield* fs.exists(classifyTs)
      if (typedClassify) {
        yield* fs.writeFileString(path.join(dev, 'tooling/land-line/classify.ts'), yield* fs.readFileString(classifyTs))
      } else {
        yield* fs.writeFileString(path.join(dev, 'tooling/land-line/classify.sh'), yield* fs.readFileString(path.join(root, 'tooling/land-line/classify.sh')))
      }
      yield* fs.writeFileString(path.join(dev, 'apps/web/artifacts/generated/panel-demo-desktop.webp'), 'old')
      yield* fs.writeFileString(path.join(dev, `${captureStamps}/panel.demo.txt`), 'old-hash\n')
      yield* fs.writeFileString(path.join(dev, 'verification/features/generated.json'), '{}\n')
      yield* expectGit(dev, ['add', '-A'])
      yield* expectGit(dev, ['commit', '-qm', 'base'])
      yield* expectGit(dev, ['push', '-q', 'origin', 'main'])
      yield* expectGit(t, ['clone', '-q', origin, wt])
      if (typedClassify) yield* fs.symlink(path.join(root, 'node_modules'), path.join(wt, 'node_modules'))

      yield* fs.makeDirectory(bin, { recursive: true })
      const fakeNode = `#!/usr/bin/env bash
case "$*" in
  "--run captures:check")
    if [ -s "${stale}" ]; then while read -r g; do echo "✗ $g: 1 capture(s), UI changed since"; done <"${stale}"; exit 1; fi
    echo "✓ every committed capture matches its UI"; exit 0 ;;
  "--run proofs:generate -- --group "*)
    g=\${@: -1}; grep -qx "$g" "${broken}" 2>/dev/null && exit 1
    echo "$g" >>"${retook}"; p=\${g#panel:}
    printf 'new' >"apps/web/artifacts/generated/panel-\${p}-desktop.webp"; echo new-hash >"${captureStamps}/panel.\${p}.txt"
    echo '{"touched":true}' >verification/features/generated.json ;;
  "tooling/land-queue/publish.ts "*)
    git push -q origin HEAD:refs/heads/main ;;
  *tooling/land-line/classify.ts*)
    exec ${`'${process.execPath}'`} "$@" ;;
esac
`
      yield* fs.writeFileString(path.join(bin, 'node'), fakeNode)
      yield* fs.writeFileString(path.join(bin, 'pnpm'), '#!/usr/bin/env bash\nexit 0\n')
      yield* fs.chmod(path.join(bin, 'node'), 0o755)
      yield* fs.chmod(path.join(bin, 'pnpm'), 0o755)

      const script = path.join(root, 'tooling/land-queue/retake-main.ts')
      const basePath = process.env['PATH'] ?? ''
      const run = Effect.gen(function* () {
        const result = yield* exec(process.execPath, [script], {
          cwd: root,
          env: {
            ...gitEnv,
            PATH: `${bin}:${basePath}`,
            RETAKE_MAIN_WORKTREE: wt,
            RETAKE_MAIN_STATE: state,
          },
        })

        return { ...result, out: `${result.stdout}${result.stderr}` }
      })
      const log = Effect.gen(function* () {
        const result = yield* exec('git', ['--git-dir', origin, 'log', '--format=%s', 'main'], { env: gitEnv })

        return result.stdout.split('\n').filter(line => line !== '')
      })

      yield* fs.writeFileString(stale, 'panel:demo\n')
      const first = yield* run
      assert.strictEqual(first.code, 0, first.out)
      const subjects = yield* log
      assert.strictEqual(subjects[0], 'test(web): retake panel:demo on main', `${first.code}:${first.out}`)
      assert.strictEqual(subjects.length, 2, first.out)

      const names = yield* exec('git', ['--git-dir', origin, 'show', '--name-only', '--format=', 'main'], { env: gitEnv })
      assert.deepStrictEqual(
        names.stdout
          .split('\n')
          .filter(line => line !== '')
          .sort(),
        [`${captureStamps}/panel.demo.txt`, 'apps/web/artifacts/generated/panel-demo-desktop.webp'],
      )
      assert.include(first.out, 'not pushing files outside the captures: verification/features/generated.json')
      const body = yield* exec('git', ['--git-dir', origin, 'log', '-1', '--format=%B', 'main'], { env: gitEnv })
      assert.include(body.stdout.split('\n'), 'Changelog: none')

      yield* fs.writeFileString(retook, '')
      const second = yield* run
      assert.strictEqual(second.code, 0, second.out)
      assert.strictEqual(yield* fs.readFileString(retook), '')
      assert.strictEqual((yield* log).length, 2)

      yield* expectGit(dev, ['pull', '-q', 'origin', 'main'])
      yield* fs.writeFileString(path.join(dev, 'README.md'), 'x\n')
      yield* expectGit(dev, ['add', '-A'])
      yield* expectGit(dev, ['commit', '-qm', 'feat: a line'])
      yield* expectGit(dev, ['push', '-q', 'origin', 'main'])
      yield* fs.writeFileString(stale, '')
      const fresh = yield* run
      assert.strictEqual(fresh.code, 0, fresh.out)
      assert.strictEqual((yield* log)[0], 'feat: a line')

      yield* fs.writeFileString(path.join(dev, 'README.md'), 'x\ny\n')
      yield* expectGit(dev, ['add', '-A'])
      yield* expectGit(dev, ['commit', '-qm', 'feat: another line'])
      yield* expectGit(dev, ['push', '-q', 'origin', 'main'])
      yield* fs.writeFileString(stale, 'panel:broken\n')
      yield* fs.writeFileString(broken, 'panel:broken\n')
      const failed = yield* run
      assert.include(failed.out, 'could not retake panel:broken')
      assert.strictEqual((yield* log)[0], 'feat: another line')

      yield* fs.writeFileString(path.join(dev, 'README.md'), 'x\ny\nz\n')
      yield* expectGit(dev, ['add', '-A'])
      yield* expectGit(dev, ['commit', '-qm', 'feat: a third line'])
      yield* expectGit(dev, ['push', '-q', 'origin', 'main'])
      const skipped = yield* run
      assert.match(skipped.out, /panel:broken failed at .*, skipped/u)

      const lock = path.join(state, '.lock')
      yield* fs.makeDirectory(lock)
      const locked = yield* run
      assert.strictEqual(locked.out, '')
      assert.isTrue(yield* fs.exists(path.join(state, '.pending')))
      yield* fs.remove(lock, { recursive: true, force: true })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
