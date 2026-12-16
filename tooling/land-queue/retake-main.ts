import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Config, Console, Duration, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `node tooling/land-queue/retake-main.ts`: retake on main every capture group `node --run captures:check` calls stale,
 * and push the pictures and stamps as one follow-up commit, fast-forward only. `landq.sh` starts it after each push
 * (`retake_main=` in landq.conf).
 *
 * Lines do not retake for main: a capture conflict takes main's side and drops the line's stamps
 * (`tooling/land-line/classify.sh` `capture`), and a line that changed a view without retaking lands with that group
 * stale. This job is what makes both fresh again, so neither refuses a line.
 *
 * The commit is pushed without a gate, so it holds captures and stamps only (classify `capture`): anything else a retake
 * wrote is discarded and named. One run at a time; a push while it runs leaves a .pending mark and the loop takes the
 * newest main next. A push that loses the race to the queue retakes again on the new main.
 *
 *   RETAKE_MAIN_WORKTREE  required: a git clone of the repository this job owns (never an agent's checkout), with origin
 *   RETAKE_MAIN_STATE     the lock, pending mark, last retaken sha and failed groups; defaults to <worktree>.retake-state
 *   RETAKE_MAIN_BACKOFF   seconds a group whose retake failed is skipped (21600): a broken scene must not cost every push
 */

interface ExecResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

interface ExecOptions {
  readonly cwd?: string
  readonly env?: Record<string, string>
  readonly timeoutSeconds?: number
}

const exec = Effect.fnUntraced(function* (command: string, args: ReadonlyArray<string>, options: ExecOptions = {}) {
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
      const io = Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode], {
        concurrency: 'unbounded',
      })
      const captured =
        options.timeoutSeconds === undefined ? Effect.map(io, tuple => Option.some(tuple)) : Effect.timeoutOption(io, Duration.seconds(options.timeoutSeconds))
      const result = yield* captured
      if (Option.isNone(result)) {
        yield* handle.kill().pipe(Effect.ignore)

        return { code: 124, stdout: '', stderr: '' } satisfies ExecResult
      }
      const [stdout, stderr, exitCode] = result.value

      return { code: Number(exitCode), stdout, stderr } satisfies ExecResult
    }),
  ).pipe(Effect.orElseSucceed((): ExecResult => ({ code: 127, stdout: '', stderr: '' })))
})

const two = (value: number) => String(value).padStart(2, '0')

const stamp = (millis: number) => {
  const date = new Date(millis)
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

const clock = (millis: number) => {
  const date = new Date(millis)
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

const trimEnd = (text: string) => text.replace(/\n+$/u, '')

const retakeCommand = (group: string) => {
  if (group.startsWith('panel:')) {
    return {
      command: 'node',
      args: ['--run', 'proofs:generate', '--', '--group', group],
      env: { NOTRECODE_SCREENSHOTS: '1' },
      timeoutSeconds: 900,
    } as const
  }
  if (group.startsWith('scene:')) {
    return {
      command: 'pnpm',
      args: ['exec', 'vitest', 'run', '--project', 'system', 'apps/web/test/scene-captures.system.test.ts', '-t', 'opens every scene'],
      env: { NOTRECODE_SCREENSHOTS: '1', NOTRECODE_SCENE_PLUGINS: group.slice('scene:'.length) },
      timeoutSeconds: 900,
    } as const
  }
  return undefined
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const worktree = yield* Config.String('RETAKE_MAIN_WORKTREE').pipe(Config.option)
  if (Option.isNone(worktree) || worktree.value === '') {
    yield* Console.error('set RETAKE_MAIN_WORKTREE to a clone this job owns: git clone <origin> <dir>')
    return 1
  }
  const wt = worktree.value
  const state = yield* Config.String('RETAKE_MAIN_STATE').pipe(Config.option)
  const directory = Option.getOrElse(state, () => `${wt}.retake-state`)
  const backoffText = yield* Config.String('RETAKE_MAIN_BACKOFF').pipe(Config.option)
  const parsedBackoff = Number(Option.getOrElse(backoffText, () => '21600'))
  const backoff = Number.isFinite(parsedBackoff) ? parsedBackoff : 21600

  const dotGit = path.join(wt, '.git')
  const hasClone = yield* fs.stat(dotGit).pipe(
    Effect.map(info => info.type === 'Directory' || info.type === 'SymbolicLink'),
    Effect.orElseSucceed(() => false),
  )
  if (!hasClone) {
    yield* Console.error(`retake-main: ${wt} is not a git clone: git clone <origin> ${wt}`)
    return 78
  }

  yield* fs.makeDirectory(directory, { recursive: true })
  const pending = path.join(directory, '.pending')
  const lock = path.join(directory, '.lock')
  const failedFile = path.join(directory, 'failed')
  const lastSha = path.join(directory, 'last-sha')
  yield* fs.writeFileString(pending, '')

  const locked = yield* fs.makeDirectory(lock).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )
  if (!locked) return 0
  const release = fs.remove(lock, { recursive: true, force: true }).pipe(Effect.ignore)

  const readOptional = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.map(text => Option.some(text)),
      Effect.orElseSucceed(() => Option.none<string>()),
    )
  const readTrimmed = (file: string) =>
    readOptional(file).pipe(
      Effect.map(Option.getOrElse(() => '')),
      Effect.map(text => trimEnd(text).trim()),
    )

  const classify = Effect.fnUntraced(function* (file: string) {
    const typed = path.join(wt, 'tooling/land-line/classify.ts')
    const shell = path.join(wt, 'tooling/land-line/classify.sh')
    const command = (yield* fs.exists(typed)) ? { command: 'node', args: [typed, file] } : { command: 'bash', args: [shell, file] }

    return (yield* exec(command.command, command.args, { cwd: wt })).stdout.trim()
  })

  const body = Effect.gen(function* () {
    while (yield* fs.exists(pending)) {
      yield* fs.remove(pending, { force: true })
      const fetched = yield* exec('git', ['fetch', '-q', 'origin', 'main'], { cwd: wt })
      if (fetched.code !== 0) {
        yield* Console.error('retake-main: cannot fetch origin')
        return 1
      }
      const sha = (yield* exec('git', ['rev-parse', 'origin/main'], { cwd: wt })).stdout.trim()
      if ((yield* readTrimmed(lastSha)) === sha) continue

      const nowMillis = yield* Clock.currentTimeMillis
      yield* Console.log(`=== ${stamp(nowMillis)} retake-main ${sha.slice(0, 12)}`)

      const checkout = yield* exec('git', ['checkout', '-q', '-f', '--detach', sha], { cwd: wt })
      const clean = checkout.code === 0 ? yield* exec('git', ['clean', '-fdq', '-e', 'node_modules'], { cwd: wt }) : checkout
      if (clean.code !== 0) return 1
      const install = yield* exec('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], { cwd: wt })
      if (install.code !== 0) {
        yield* Console.error(`retake-main: pnpm install failed on ${sha.slice(0, 12)}`)
        return 1
      }

      const check = yield* exec('node', ['--run', 'captures:check'], { cwd: wt, timeoutSeconds: 900 })
      const out = `${check.stdout}${check.stderr}`
      if (out.includes('every committed capture')) {
        yield* Console.log('fresh')
        yield* fs.writeFileString(lastSha, `${sha}\n`)
        continue
      }

      const groups: Array<string> = []
      for (const line of out.split('\n')) {
        const match = /^✗ ((?:panel|scene):[A-Za-z0-9._-]+):/u.exec(line)
        if (match?.[1] !== undefined) groups.push(match[1])
      }

      let retaken = ''
      let failed = ''
      const now = Math.floor((yield* Clock.currentTimeMillis) / 1000)
      for (const group of groups) {
        const failureLog = yield* readOptional(failedFile)
        const recorded = Option.getOrUndefined(
          Option.map(
            failureLog,
            text =>
              text
                .split('\n')
                .map(line => line.trim().split(/\s+/u))
                .filter(fields => fields[0] === group)
                .at(-1)?.[1],
          ),
        )
        if (recorded !== undefined && now - Number(recorded) < backoff) {
          yield* Console.log(`retake-main: ${group} failed at ${clock(Number(recorded) * 1000)}, skipped`)
          continue
        }
        const spec = retakeCommand(group)
        const logFile = path.join(directory, `retake-${group.replace(':', '.')}.log`)
        if (spec === undefined) {
          failed = `${failed} ${group}`
          yield* fs.writeFileString(failedFile, `${group} ${String(now)}\n`, { flag: 'a' })
          yield* fs.writeFileString(logFile, '')
          continue
        }
        const retakenRun = yield* exec(spec.command, spec.args, { cwd: wt, env: { ...spec.env }, timeoutSeconds: spec.timeoutSeconds })
        yield* fs.writeFileString(logFile, `${retakenRun.stdout}${retakenRun.stderr}`)
        if (retakenRun.code === 0) {
          retaken = `${retaken} ${group}`
        } else {
          failed = `${failed} ${group}`
          yield* fs.writeFileString(failedFile, `${group} ${String(now)}\n`, { flag: 'a' })
        }
      }

      if (failed !== '') {
        yield* Console.log(`retake-main: could not retake${failed} (logs: ${directory}/retake-<group>.log); retried after ${String(backoff)}s`)
      }

      const status = yield* exec('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: wt })
      let keep: Array<string> = []
      let drop = ''
      for (const line of status.stdout.split('\n')) {
        if (line === '') continue
        const file = line.slice(3)
        const kind = yield* classify(file)
        if (kind === 'capture') keep = [...keep, file]
        else drop = `${drop} ${file}`
      }
      if (drop !== '') yield* Console.log(`retake-main: not pushing files outside the captures:${drop}`)
      if (keep.length === 0) {
        yield* fs.writeFileString(lastSha, `${sha}\n`)
        continue
      }

      const added = yield* exec('git', ['add', '-A', '--', ...keep], { cwd: wt })
      const committed =
        added.code === 0
          ? yield* exec(
              'git',
              [
                'commit',
                '-q',
                '-m',
                `test(web): retake${retaken === '' ? ' stale captures' : retaken} on main`,
                '-m',
                'retake-main retook the capture groups captures:check called stale after a push, on main itself, so a line never retakes or refuses for them.',
                '-m',
                'Changelog: none',
              ],
              { cwd: wt },
            )
          : added
      if (committed.code !== 0) return 1

      const publish = yield* exec('node', ['tooling/land-queue/publish.ts', '--repo', wt, '--expect', sha, '--candidate', 'HEAD'], { cwd: wt })
      if (publish.code === 0) {
        const head = (yield* exec('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: wt })).stdout.trim()
        yield* Console.log(`pushed ${head}:${retaken}`)
        const tip = (yield* exec('git', ['rev-parse', 'HEAD'], { cwd: wt })).stdout.trim()
        yield* fs.writeFileString(lastSha, `${tip}\n`)
      } else {
        yield* Console.log('retake-main: not published (the tip moved or origin refused); retaking on the new main')
        yield* fs.writeFileString(pending, '')
      }
    }

    return 0
  })

  return yield* body.pipe(Effect.ensuring(release))
})

if (import.meta.main) {
  NodeRuntime.runMain(
    program.pipe(
      Effect.provide(NodeServices.layer),
      Effect.map(code => {
        process.exitCode = code
      }),
    ),
  )
}
