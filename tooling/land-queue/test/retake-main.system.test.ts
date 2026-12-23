import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Console, Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { retakeMain } from '../retake-main.ts'

/**
 * `retake-main.ts`: after a push, main retakes the capture groups captures:check calls stale and pushes them as one
 * follow-up commit, so a line never retakes or refuses for a capture (capture-conflict-stub.sh drops its stamps). Runs
 * the real tool on a scratch origin, with node and pnpm answering captures:check and the retake commands. The first run
 * is the command itself; the others run its program here, since six Node starts took most of the case's time.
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

/** One run of the tool's program in this process, with the environment its command would get. */
const retakeHere = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    let out = ''
    const print = (...parts: ReadonlyArray<unknown>) => {
      out += `${parts.join(' ')}\n`
    }
    const console: Console.Console = Object.assign(Object.create(globalThis.console), { log: print, error: print })
    const code = yield* retakeMain.pipe(
      Effect.provideService(Console.Console, console),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(command =>
          spawner.spawn(
            command._tag === 'StandardCommand'
              ? ChildProcess.make(command.command, command.args, { ...command.options, env: { ...env, ...command.options.env } })
              : command,
          ),
        ),
      ),
    )

    return { code, out }
  })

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

      yield* fs.makeDirectory(dev)
      yield* expectGit(dev, ['init', '-q', '-b', 'main'])

      const captureStamps = 'apps/web/artifacts/capture-stamps'
      yield* fs.makeDirectory(path.join(dev, captureStamps), { recursive: true })
      yield* fs.makeDirectory(path.join(dev, 'apps/web/artifacts/generated'), { recursive: true })
      yield* fs.makeDirectory(path.join(dev, 'verification/features'), { recursive: true })
      yield* fs.writeFileString(path.join(dev, 'apps/web/artifacts/generated/panel-demo-desktop.webp'), 'old')
      yield* fs.writeFileString(path.join(dev, `${captureStamps}/panel.demo.txt`), 'old-hash\n')
      yield* fs.writeFileString(path.join(dev, 'verification/features/generated.json'), '{}\n')
      yield* expectGit(dev, ['add', '-A'])
      yield* expectGit(dev, ['commit', '-qm', 'base'])
      yield* expectGit(t, ['clone', '-q', '--bare', dev, origin])
      yield* expectGit(t, ['clone', '-q', origin, wt])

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
esac
`
      yield* fs.writeFileString(path.join(bin, 'node'), fakeNode)
      yield* fs.writeFileString(path.join(bin, 'pnpm'), '#!/usr/bin/env bash\nexit 0\n')
      yield* fs.chmod(path.join(bin, 'node'), 0o755)
      yield* fs.chmod(path.join(bin, 'pnpm'), 0o755)

      const script = path.join(root, 'tooling/land-queue/retake-main.ts')
      const basePath = process.env['PATH'] ?? ''
      const env = { ...gitEnv, PATH: `${bin}:${basePath}`, RETAKE_MAIN_WORKTREE: wt, RETAKE_MAIN_STATE: state }
      const command = Effect.map(exec(process.execPath, [script], { cwd: root, env }), result => ({
        code: result.code,
        out: `${result.stdout}${result.stderr}`,
      }))
      const run = retakeHere(env)
      /** Another line lands on origin's main. */
      const lands = (title: string) =>
        Effect.gen(function* () {
          const commit = yield* expectGit(origin, ['commit-tree', '-p', 'main', '-m', title, 'main^{tree}'])
          yield* expectGit(origin, ['update-ref', 'refs/heads/main', commit.stdout.trim()])
        })
      const log = Effect.gen(function* () {
        const result = yield* exec('git', ['--git-dir', origin, 'log', '--format=%s', 'main'], { env: gitEnv })

        return result.stdout.split('\n').filter(line => line !== '')
      })

      yield* fs.writeFileString(stale, 'panel:demo\n')
      const first = yield* command
      assert.strictEqual(first.code, 0, first.out)
      const subjects = yield* log
      assert.strictEqual(subjects[0], 'test(web): retake panel:demo on main', `${first.code}:${first.out}`)
      assert.strictEqual(subjects.length, 2, first.out)
      assert.match(first.out, /^pushed [0-9a-f]{12}: panel:demo$/mu)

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

      yield* lands('feat: a line')
      yield* fs.writeFileString(stale, '')
      const fresh = yield* run
      assert.strictEqual(fresh.code, 0, fresh.out)
      assert.strictEqual((yield* log)[0], 'feat: a line')

      yield* lands('feat: another line')
      yield* fs.writeFileString(stale, 'panel:broken\n')
      yield* fs.writeFileString(broken, 'panel:broken\n')
      const failed = yield* run
      assert.include(failed.out, 'could not retake panel:broken')
      assert.strictEqual((yield* log)[0], 'feat: another line')

      yield* lands('feat: a third line')
      const skipped = yield* run
      assert.match(skipped.out, /panel:broken failed at .*, skipped/u)

      const lock = path.join(state, '.lock')
      yield* fs.makeDirectory(lock)
      const locked = yield* run
      assert.deepStrictEqual(locked, { code: 0, out: '' })
      assert.isTrue(yield* fs.exists(path.join(state, '.pending')))
      yield* fs.remove(lock, { recursive: true, force: true })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
