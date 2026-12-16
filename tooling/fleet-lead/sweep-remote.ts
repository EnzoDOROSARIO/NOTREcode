import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Config, Console, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `node tooling/fleet-lead/sweep-remote.ts`: one pass over processes of this user whose args or cwd sit in
 * `~/fleet/wt/<name>/` while no tmux session `<name>` is live, and scratch `notre serve :<port>` servers orphaned
 * longer than `SWEEP_MIN` seconds.
 *
 * A persistent installation is never reaped (2026-12-07: this pass killed notre-live on :7351 at 13:29, one hour after a
 * restart, because titleProcess retitles the live server to `notre serve :7351` and it matched). A `notre serve` is
 * reaped only when its NOTRECODE_HOME sits under a scratch root: /tmp, $TMPDIR, a `.tmp/` folder or a `tmp-ci/` root
 * (`SWEEP_SCRATCH`), so the decision is an allowlist; an absent or unknown home is kept. `SWEEP_KEEP` (default 7351) is
 * the second guard: a persistent port is never reaped. `SWEEP_DRY=1` prints the decision for the live process table and
 * kills nothing; `SWEEP_MIN=0` drops the age rule, for a proof run.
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
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        { concurrency: 'unbounded' },
      )

      return { code: Number(exitCode), stdout, stderr } satisfies ExecResult
    }),
  ).pipe(Effect.orElseSucceed((): ExecResult => ({ code: 127, stdout: '', stderr: '' })))
})

export interface WorktreeObservation {
  readonly pid: number
  readonly args: string
  readonly name: string
  /** The session's log or worktree moved in the last 10 minutes: a session that just started may have no tmux yet. */
  readonly recent: boolean
  readonly logExists: boolean
}

export interface ScratchCandidate {
  readonly pid: number
  readonly ppid: number
  readonly etime: string
  readonly port: string
}

export interface ScratchDecision {
  readonly kind: 'KEEP' | 'REAP'
  readonly reason: string
}

const globRegExp = (pattern: string) => {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
  return new RegExp(`^${escaped}$`, 'u')
}

export class SweepRemote {
  /** A command line the pass never touches: the agent runtimes and the tools this pass itself starts. */
  static skipArgs = (args: string): boolean =>
    args.startsWith('tmux') ||
    args.includes('/tmux ') ||
    args.startsWith('git ') ||
    args.includes('/git ') ||
    args.startsWith('rm ') ||
    args.startsWith('du ') ||
    args.startsWith('find ') ||
    args.startsWith('ssh ') ||
    (args.startsWith('bash -c ') && args.includes('worktree'))

  /** The worktree name named in a process's args: `~/fleet/wt/<name>…` or `~/wt/<name>…`. */
  static worktreeNameFromArgs = (home: string, args: string): string | null => {
    for (const marker of [`${home}/fleet/wt/`, `${home}/wt/`]) {
      const at = args.indexOf(marker)
      if (at < 0) continue
      let rest = args.slice(at + marker.length)
      const stop = rest.search(/[ /]/u)
      if (stop >= 0) rest = rest.slice(0, stop)
      if (rest !== '') return rest
    }
    return null
  }

  /** The worktree name named in a process's cwd when its command line names none. */
  static worktreeNameFromCwd = (home: string, cwd: string): string | null => {
    for (const marker of [`${home}/fleet/wt/`, `${home}/wt/`]) {
      if (!cwd.startsWith(marker)) continue
      const rest = cwd.slice(marker.length)
      const stop = rest.indexOf('/')
      const name = stop < 0 ? rest : rest.slice(0, stop)
      if (name !== '') return name
    }
    return null
  }

  static deriveWorktreeName = (home: string, args: string, cwd: string): string =>
    SweepRemote.worktreeNameFromArgs(home, args) ?? SweepRemote.worktreeNameFromCwd(home, cwd) ?? ''

  /** The pids the worktree pass sweeps: not skipped, named, not `_lander`, no live session, old enough and logged. */
  static planWorktreeSweep = (input: {
    readonly selfPid: number
    readonly liveSessions: ReadonlyArray<string>
    readonly observations: ReadonlyArray<WorktreeObservation>
  }): ReadonlyArray<number> =>
    input.observations
      .filter(
        observation =>
          observation.pid !== input.selfPid &&
          !SweepRemote.skipArgs(observation.args) &&
          observation.name !== '' &&
          observation.name !== '_lander' &&
          !input.liveSessions.includes(observation.name) &&
          !observation.recent &&
          observation.logExists,
      )
      .map(observation => observation.pid)

  /** `NOTRECODE_HOME` out of `/proc/<pid>/environ` (`NUL`-separated). */
  static envHomeFromProc = (text: string): string => {
    for (const entry of text.split(/\0|\n/u)) {
      if (entry.startsWith('NOTRECODE_HOME=')) return entry.slice('NOTRECODE_HOME='.length)
    }
    return ''
  }

  /** `NOTRECODE_HOME` out of `ps eww -o command= -p <pid>`, which separates the environment on spaces. */
  static envHomeFromPs = (command: string): string => {
    for (const token of command.split(/\s+/u)) {
      if (token.startsWith('NOTRECODE_HOME=')) return token.slice('NOTRECODE_HOME='.length)
    }
    return ''
  }

  /** `[[dd-]hh:]mm:ss` as seconds, with the shell's defaults for an omitted field. */
  static etimeSeconds = (etime: string): number => {
    let rest = etime
    let days = 0
    if (rest.includes('-')) {
      const dash = rest.indexOf('-')
      days = Number(rest.slice(0, dash)) || 0
      rest = rest.slice(dash + 1)
    }
    const parts = rest.split(':')
    let hours = 0
    let minutes = 0
    let seconds = 0
    if (parts.length >= 3) {
      hours = Number(parts[0]) || 0
      minutes = Number(parts[1]) || 0
      seconds = Number(parts[2]) || 0
    } else {
      minutes = Number(parts[0]) || 0
      seconds = Number(parts[1]) || 0
    }
    return days * 86400 + hours * 3600 + minutes * 60 + seconds
  }

  /** The scratch roots whose `notre serve` may be reaped (`SWEEP_SCRATCH`, whitespace-separated). */
  static scratchPatterns = (text: string): ReadonlyArray<string> => text.split(/\s+/u).filter(pattern => pattern !== '')

  /** True only when the home is under a scratch root: an absent or unknown home is never scratch. */
  static isScratchHome = (home: string, patterns: ReadonlyArray<string>): boolean => home !== '' && patterns.some(pattern => globRegExp(pattern).test(home))

  /** The `notre serve :<port>` rows of `ps -Ao pid=,ppid=,etime=,command=` whose parent is a reaper. */
  static scratchCandidates = (psOutput: string, reapers: ReadonlySet<number>): ReadonlyArray<ScratchCandidate> => {
    const rows: Array<ScratchCandidate> = []
    for (const line of psOutput.split('\n')) {
      const fields = line.trim().split(/\s+/u)
      if (fields.length < 6) continue
      const [pidText, ppidText, etime, command, subcommand, port] = fields
      if (pidText === undefined || ppidText === undefined || etime === undefined) continue
      if (command !== 'notre' || subcommand !== 'serve' || port === undefined || !/^:[0-9]+$/u.test(port)) continue
      const pid = Number(pidText)
      const ppid = Number(ppidText)
      if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !reapers.has(ppid)) continue
      rows.push({ pid, ppid, etime, port })
    }
    return rows
  }

  /** The pass's whole rule for one scratch server: port guard, then scratch-root allowlist, else keep. */
  static decideScratchServer = (input: {
    readonly port: string
    readonly home: string
    readonly keepPorts: ReadonlyArray<string>
    readonly patterns: ReadonlyArray<string>
  }): ScratchDecision => {
    const portNumber = input.port.startsWith(':') ? input.port.slice(1) : input.port
    if (input.keepPorts.includes(portNumber)) return { kind: 'KEEP', reason: 'port guard' }
    if (SweepRemote.isScratchHome(input.home, input.patterns)) return { kind: 'REAP', reason: `home ${input.home}` }
    return { kind: 'KEEP', reason: `home ${input.home === '' ? 'unknown' : input.home}` }
  }
}

const two = (value: number) => String(value).padStart(2, '0')

const clockTime = (millis: number) => {
  const date = new Date(millis)
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const envText = (name: string, fallback: string) => Config.String(name).pipe(Config.option, Effect.map(Option.getOrElse(() => fallback)))

  const home = yield* envText('HOME', '')
  const currentPath = yield* envText('PATH', '')
  const sweepMin = Number(yield* envText('SWEEP_MIN', '3600'))
  const keepText = yield* envText('SWEEP_KEEP', '7351')
  const scratchText = yield* envText('SWEEP_SCRATCH', '/tmp/* /private/tmp/* *.tmp/* */tmp-ci/*')
  const dry = (yield* envText('SWEEP_DRY', '0')) === '1'
  const patterns = SweepRemote.scratchPatterns(scratchText)
  const keepPorts = keepText.split(/\s+/u).filter(port => port !== '')
  const environment = { PATH: `${home}/.nix-profile/bin:${currentPath}` }
  const run = (command: string, args: ReadonlyArray<string>) => exec(command, args, { env: environment })

  const sessionsOutput = yield* run('tmux', ['ls'])
  const liveSessions = sessionsOutput.stdout
    .split('\n')
    .map(line => line.split(':')[0] ?? '')
    .filter(name => name !== '')

  const timestamp = yield* Clock.currentTimeMillis
  const selfPid = process.pid
  const listed: Array<WorktreeObservation> = []
  const uid = (yield* run('id', ['-u'])).stdout.trim()
  if (uid !== '') {
    const table = yield* run('ps', ['-o', 'pid=,args=', '-u', uid])
    for (const line of table.stdout.split('\n')) {
      const match = /^\s*(\d+)\s+(.*)$/u.exec(line)
      if (match?.[1] === undefined || match[2] === undefined) continue
      const pid = Number(match[1])
      const args = match[2]
      if (!Number.isInteger(pid) || pid === selfPid || SweepRemote.skipArgs(args)) continue
      let name = SweepRemote.worktreeNameFromArgs(home, args)
      let cwd = ''
      if (name === null) {
        const proc = yield* fs.exists('/proc').pipe(Effect.orElseSucceed(() => false))
        if (proc) {
          cwd = yield* fs.readLink(`/proc/${String(pid)}/cwd`).pipe(Effect.orElseSucceed(() => ''))
        } else {
          const found = yield* run('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'])
          cwd =
            found.stdout
              .split('\n')
              .find(line => line.startsWith('n'))
              ?.slice(1) ?? ''
        }
        name = SweepRemote.worktreeNameFromCwd(home, cwd)
      }
      if (name === null) continue
      const logPath = path.join(home, 'fleet/logs', `${name}.log`)
      const worktreePath = path.join(home, 'fleet/wt', name)
      const recentOf = (file: string) =>
        fs.stat(file).pipe(
          Effect.map(info =>
            Option.match(info.mtime, {
              onNone: () => false,
              onSome: date => timestamp - date.getTime() < 10 * 60 * 1000,
            }),
          ),
          Effect.orElseSucceed(() => false),
        )
      const [logRecent, wtRecent, logExists] = yield* Effect.all(
        [recentOf(logPath), recentOf(worktreePath), fs.exists(logPath).pipe(Effect.orElseSucceed(() => false))],
        { concurrency: 3 },
      )
      listed.push({ pid, args, name, recent: logRecent || wtRecent, logExists })
    }
  }

  const killList = SweepRemote.planWorktreeSweep({ selfPid, liveSessions, observations: listed })
  if (dry && killList.length > 0) {
    yield* Console.log(`WOULD SWEEP worktrees:${killList.map(pid => ` ${String(pid)}`).join('')}`)
  } else if (killList.length > 0) {
    const args = killList.map(String)
    yield* run('kill', args)
    yield* Effect.sleep('3 seconds')
    yield* run('kill', ['-9', ...args])
    const now = yield* Clock.currentTimeMillis
    yield* fs
      .writeFileString(path.join(home, 'fleet/logs/vibe-cleanup.log'), `${clockTime(now)} swept ${String(killList.length)} orphan processes\n`, {
        flag: 'a',
      })
      .pipe(Effect.ignore)
  }

  const reapers = new Set<number>([1])
  const systemd = yield* run('pgrep', ['-x', 'systemd'])
  for (const line of systemd.stdout.split('\n')) {
    const pid = Number(line.trim())
    if (Number.isInteger(pid) && pid > 0) reapers.add(pid)
  }
  const psTable = yield* run('ps', ['-Ao', 'pid=,ppid=,etime=,command='])
  const candidates = SweepRemote.scratchCandidates(psTable.stdout, reapers)
  const reapList: Array<number> = []
  for (const candidate of candidates) {
    const seconds = SweepRemote.etimeSeconds(candidate.etime)
    if (!Number.isFinite(sweepMin) || !Number.isFinite(seconds) || seconds < sweepMin) continue
    const procEnviron = yield* fs.readFileString(`/proc/${String(candidate.pid)}/environ`).pipe(Effect.orElseSucceed(() => ''))
    let envHome = SweepRemote.envHomeFromProc(procEnviron)
    if (envHome === '') {
      const eww = yield* run('ps', ['eww', '-o', 'command=', '-p', String(candidate.pid)])
      envHome = SweepRemote.envHomeFromPs(eww.stdout)
    }
    const decision = SweepRemote.decideScratchServer({ port: candidate.port, home: envHome, keepPorts, patterns })
    if (dry) {
      yield* Console.log(`${decision.kind} pid ${String(candidate.pid)} port ${candidate.port} ${decision.reason}`)
      continue
    }
    if (decision.kind === 'REAP') reapList.push(candidate.pid)
  }
  if (reapList.length > 0) {
    const args = reapList.map(String)
    yield* run('kill', args)
    yield* Effect.sleep('3 seconds')
    yield* run('kill', ['-9', ...args])
    const now = yield* Clock.currentTimeMillis
    yield* fs
      .writeFileString(
        path.join(home, 'fleet/logs/vibe-cleanup.log'),
        `${clockTime(now)} stopped ${String(reapList.length)} orphaned scratch servers:${reapList.map(pid => ` ${String(pid)}`).join('')}\n`,
        { flag: 'a' },
      )
      .pipe(Effect.ignore)
  }
})

if (import.meta.main) {
  NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer), Effect.asVoid))
}
