import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Config, Console, Effect, FileSystem, Option, Path, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { QueueConfRules } from './conf.ts'

/**
 * `node tooling/land-queue/deploy-lander.ts [--dry-run] [--when-idle] [--drift]`: put the land command's script on every
 * lander. The queue consumer runs `--drift` before it picks a lander and the plain deploy for a host whose copy is old
 * (`landing-host-steps.ts`); `landing.scripts` and `landing.installScripts` run the same two. This file is the one place
 * that knows the sha256 and where each lander's copy lives.
 *
 * Which script: the one the host's `cmd=` runs. `land-git.sh` is main@origin's in LANDER_DEPLOY_REPO (`jj file show`, else
 * `git cat-file origin/main:` when that is a bare repo). `land-project.sh` is the file beside this one, because
 * the repository such a queue lands is another project's. These two are the whole list of files a host runs from a copy: a
 * `cmd=` or `dest=` that names any other file is left out. A helper such as `orphan-sweep.ts` runs from the gate's own
 * checkout, and a copy beside land-git.sh would be taken instead of that one and fail, because its imports are not there.
 *
 * A source that fails `bash -n` refuses the whole deploy (exit 2) before any host is touched. A host whose copy is
 * already current is left alone; else it keeps `<script>.bak-<stamp>` and gets the new file through a same-directory temp
 * file, whose sha256 is compared before the `mv`: a copy that breaks off leaves the old file whole.
 *
 * A busy lander is skipped, never interrupted: a batch `running` on it (`<fleet>/landq.sh status`) or a live
 * `/tmp/land-git.lock/pid` on it. `--when-idle` waits for those to clear instead (poll LANDER_DEPLOY_POLL_MS, at most
 * LANDER_DEPLOY_MAX_WAIT_MS). An unreachable host is skipped at once. A reached host whose sha256 then differs exits 1.
 *
 * `--drift` is read-only: `main <sha> <script>` per script in use, then `ok <host>` or `skip <host>: <why>` per host.
 * Exit 0 when one lander matches, 3 when none does, 4 when none answered, 2 when a source is unreadable.
 *
 * Every location comes from the environment, nothing names a machine:
 *   LANDER_DEPLOY_REPO     jj checkout or bare repo main@origin is read from (required)
 *   LANDER_DEPLOY_FLEET    folder holding landq.sh, for the running-batch check (required)
 *   LANDER_DEPLOY_HOSTS    space separated `name[,ssh=<alias>][,dest=<path>|,cmd=bash <path>]`, `ssh=local` for this host;
 *                          else the `host` lines of LANDQ_CONFIG minus its `never=` hosts
 *   LANDER_DEPLOY_LOCK     the lock a running gate holds on its host (default /tmp/land-git.lock)
 */

const folder = 'tooling/land-queue'
const sshOptions = ['-o', 'ConnectTimeout=6', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15']
const usage = 'usage: deploy-lander.ts [--dry-run] [--when-idle] [--drift]'

export interface LanderHost {
  readonly name: string
  readonly ssh: string
  readonly dest: string
  /** The versioned script `dest` is a copy of. */
  readonly script: LanderScript
}

type LanderScript = 'land-git.sh' | 'land-project.sh'

interface Source {
  readonly script: LanderScript
  readonly text: string
  readonly sha: string
  /** Where the text was read, for a person. */
  readonly from: string
}

interface Target {
  readonly host: LanderHost
  readonly source: Source
}

type Busy = { readonly kind: 'batch' | 'down'; readonly why: string }

export class DeployLanderRules {
  /** One host spec; undefined for a placeholder name, or a file that is not one of the two versioned scripts. */
  static spec = (spec: string): LanderHost | undefined => {
    const host = QueueConfRules.host(spec)
    const dest = spec
      .split(',')
      .slice(1)
      .find(pair => pair.startsWith('dest='))
      ?.slice('dest='.length)
    const path = dest ?? host.command.split(/\s+/u).find(word => word.endsWith('.sh')) ?? ''
    const file = path.split('/').at(-1) ?? ''
    if (host.name === '' || host.name === 'local' || (file !== 'land-git.sh' && file !== 'land-project.sh')) return undefined

    return { name: host.name, ssh: host.ssh, dest: path, script: file }
  }

  /** The hosts to compare: LANDER_DEPLOY_HOSTS when set, else landq.conf's host lines minus `never=`. Last spec wins. */
  static hosts = (input: { readonly specs: string; readonly conf: string }): ReadonlyArray<LanderHost> => {
    const fromEnv = input.specs.trim() === '' ? [] : input.specs.trim().split(/\s+/u)
    const conf = QueueConfRules.parse(input.conf)
    const never = (conf.get('never') ?? '').split(/\s+/u).filter(name => name !== '')
    const specs = fromEnv.length > 0 ? fromEnv : conf.hosts
    const byName = new Map<string, LanderHost>()
    for (const spec of specs) {
      const host = DeployLanderRules.spec(spec)
      if (host !== undefined && (fromEnv.length > 0 || !never.includes(host.name))) byName.set(host.name, host)
    }

    return [...byName.values()]
  }

  /** The landers `landq.sh status` shows a batch running on (`… running … on <host> mode=…`). */
  static running = (status: string): ReadonlyArray<string> =>
    status.split('\n').flatMap(line => {
      const host = line.includes(' running ') ? / on ([A-Za-z0-9_.@-]+)(?: \(lane \d+\))? mode=/u.exec(line)?.[1] : undefined
      return host === undefined ? [] : [host]
    })

  static driftCode = (input: { readonly matched: number; readonly answered: number }): number => (input.matched > 0 ? 0 : input.answered > 0 ? 3 : 4)

  static stamp = (millis: number): string =>
    new Date(millis)
      .toISOString()
      .replace(/[-:]/gu, '')
      .replace(/\.\d+Z$/u, '')
      .replace('T', '-')

  static sha256 = (text: string) =>
    Effect.promise(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).pipe(
      Effect.map(digest => Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')),
    )
}

const exec = Effect.fnUntraced(function* (command: string, args: ReadonlyArray<string>, options: { readonly cwd?: string; readonly stdin?: string } = {}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, [...args], { cwd: options.cwd, extendEnv: true, stdin: options.stdin === undefined ? 'ignore' : 'pipe' }),
      )
      const stdin = options.stdin === undefined ? Effect.void : Stream.run(Stream.encodeText(Stream.make(options.stdin)), handle.stdin)
      const [stdout, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode, Stream.runDrain(handle.stderr), stdin],
        { concurrency: 'unbounded' },
      )

      return { code: Number(exitCode), stdout }
    }),
  ).pipe(Effect.orElseSucceed(() => ({ code: 127, stdout: '' })))
})

/** One command on a lander; `ssh=local` is this host itself. */
const ssh = (host: string, command: string, stdin?: string) =>
  exec(...QueueConfRules.shell({ ssh: host, script: command, options: sshOptions }), stdin === undefined ? {} : { stdin })

export const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const argv = yield* (yield* Stdio.Stdio).args
  const flags = new Set(argv)
  const dryRun = flags.has('--dry-run')
  const whenIdle = flags.has('--when-idle')
  const drift = flags.has('--drift')
  if (argv.some(flag => !['--dry-run', '--when-idle', '--drift'].includes(flag)) || (drift && (dryRun || whenIdle))) {
    yield* Console.error(usage)
    return 64
  }

  const repo = yield* Config.String('LANDER_DEPLOY_REPO').pipe(Config.withDefault(''))
  const fleet = yield* Config.String('LANDER_DEPLOY_FLEET').pipe(Config.withDefault(''))
  if (repo === '' || fleet === '') {
    yield* Console.error('deploy-lander: set LANDER_DEPLOY_REPO and LANDER_DEPLOY_FLEET (the queue consumer passes both)')
    return 78
  }
  const pollMs = yield* Config.Number('LANDER_DEPLOY_POLL_MS').pipe(Config.withDefault(30_000))
  const maxWaitMs = yield* Config.Number('LANDER_DEPLOY_MAX_WAIT_MS').pipe(Config.withDefault(2 * 60 * 60 * 1000))
  const lock = yield* Config.String('LANDER_DEPLOY_LOCK').pipe(Config.withDefault('/tmp/land-git.lock'))
  const specs = yield* Config.String('LANDER_DEPLOY_HOSTS').pipe(Config.withDefault(''))
  const confPath = yield* Config.String('LANDQ_CONFIG').pipe(Config.withDefault(''))
  const conf = confPath === '' ? '' : yield* fs.readFileString(confPath).pipe(Effect.orElseSucceed(() => ''))
  const hosts = DeployLanderRules.hosts({ specs, conf })
  const stamp = DeployLanderRules.stamp(yield* Clock.currentTimeMillis)

  /** `land-git.sh` at main@origin, `land-project.sh` beside this file; none when it cannot be read. */
  const read = Effect.fnUntraced(function* (script: LanderScript) {
    if (script === 'land-project.sh') {
      const file = path.join(import.meta.dirname, script)
      return { text: yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => '')), from: file }
    }
    const file = `${folder}/${script}`
    const fromJj = yield* exec('jj', ['--no-pager', '--color=never', '--ignore-working-copy', 'file', 'show', file, '-r', 'main@origin'], { cwd: repo })
    const found = fromJj.code === 0 && fromJj.stdout.trim() !== '' ? fromJj : yield* exec('git', ['--git-dir', repo, 'cat-file', 'blob', `origin/main:${file}`])

    return { text: found.code === 0 ? found.stdout : '', from: `${file} at main@origin` }
  })
  const sources = new Map<LanderScript, Source>()
  for (const script of new Set(hosts.map(host => host.script))) {
    const { text, from } = yield* read(script)
    if (text.trim() === '') {
      yield* Console.error(`deploy-lander: cannot read ${from}${script === 'land-git.sh' ? ` from ${repo}` : ''}`)
      return 2
    }
    sources.set(script, { script, text, from, sha: yield* DeployLanderRules.sha256(text) })
  }
  const targets = hosts.flatMap(host => {
    const source = sources.get(host.script)
    return source === undefined ? [] : [{ host, source }]
  })

  const reachable = (host: LanderHost) => Effect.map(ssh(host.ssh, 'true'), result => result.code === 0)
  const remoteSha = (host: LanderHost, file = host.dest) =>
    Effect.map(
      ssh(host.ssh, `command -v sha256sum >/dev/null 2>&1 && sha256sum -- '${file}' || shasum -a 256 -- '${file}'`),
      result => result.stdout.trim().split(/\s+/u)[0] ?? '',
    )
  /** Succeeds on a host whose gate is running. */
  const gateRuns = `p=$(cat '${lock}/pid' 2>/dev/null) && [ -n "$p" ] && kill -0 "$p" 2>/dev/null`

  if (drift) {
    for (const source of sources.values()) yield* Console.log(`main ${source.sha} ${source.script}`)
    const answers = yield* Effect.forEach(
      targets,
      ({ host, source }) =>
        Effect.gen(function* () {
          if (!(yield* reachable(host))) return { answered: 0, matched: 0, line: `skip ${host.name}: unreachable` }
          const sha = yield* remoteSha(host)
          if (sha === '') return { answered: 1, matched: 0, line: `skip ${host.name}: cannot read the sha256 of ${host.dest}` }
          if (sha === source.sha) return { answered: 1, matched: 1, line: `ok ${host.name}` }

          return { answered: 1, matched: 0, line: `skip ${host.name}: ${source.script} ${sha.slice(0, 12)} != main ${source.sha.slice(0, 12)}` }
        }),
      { concurrency: 4 },
    )
    for (const answer of answers) yield* Console.log(answer.line)

    return DeployLanderRules.driftCode({
      matched: answers.reduce((sum, answer) => sum + answer.matched, 0),
      answered: answers.reduce((sum, answer) => sum + answer.answered, 0),
    })
  }

  const work = yield* fs.makeTempDirectoryScoped({ prefix: 'deploy-lander-' })
  for (const source of sources.values()) {
    const file = path.join(work, source.script)
    yield* fs.writeFileString(file, source.text)
    if ((yield* exec('bash', ['-n', file])).code !== 0) {
      yield* Console.error(`deploy-lander: ${source.from} fails bash -n; nothing deployed`)
      return 2
    }
  }

  if (dryRun) {
    for (const source of sources.values()) {
      yield* Console.log(`deploy-lander: plan (dry-run), source ${source.from}`)
      yield* Console.log(`  source sha256 ${source.sha}`)
    }
    for (const { host } of targets) {
      yield* Console.log(`  ${host.name}: would copy to ${host.dest} (backup ${host.script}.bak-${stamp}) after the reachability and busy checks`)
    }
    if (whenIdle) yield* Console.log(`  busy hosts: waited for (poll ${String(pollMs / 1000)}s, max ${String(maxWaitMs / 3_600_000)} h)`)
    yield* Console.log('deploy-lander: dry-run: nothing copied')
    return 0
  }

  const landq = path.join(fleet, 'landq.sh')
  const runningHosts = Effect.gen(function* () {
    if (!(yield* fs.exists(landq).pipe(Effect.orElseSucceed(() => false)))) return []

    return DeployLanderRules.running((yield* exec('bash', [landq, 'status'])).stdout)
  })
  const busy = (host: LanderHost, running: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (running.includes(host.name)) return Option.some<Busy>({ kind: 'batch', why: 'a batch is running on it (landq.sh status)' })
      if (!(yield* reachable(host))) return Option.some<Busy>({ kind: 'down', why: `unreachable (${host.ssh})` })
      const gate = yield* ssh(host.ssh, gateRuns)

      return gate.code === 0 ? Option.some<Busy>({ kind: 'batch', why: `its gate is running (${lock})` }) : Option.none<Busy>()
    })

  /** Re-checks busy right before the write, so a gate that started since the poll keeps the host pending. */
  const deployHost = ({ host, source }: Target, running: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const held = yield* busy(host, running)
      if (Option.isSome(held)) {
        yield* Console.log(`skip ${host.name}: ${held.value.why}`)
        return held.value.kind === 'batch' ? 'busy' : 'skip'
      }
      if ((yield* remoteSha(host)) === source.sha) {
        yield* Console.log(`${host.name}: ${source.sha} OK (already current)`)
        return 'ok'
      }
      const tmp = `${host.dest}.tmp.${String(process.pid)}`
      const giveUp = (why: string) =>
        Effect.gen(function* () {
          yield* ssh(host.ssh, `rm -f '${tmp}'`)
          yield* Console.log(`fail ${host.name}: ${why}; ${host.dest} is unchanged`)

          return 'fail'
        })
      if ((yield* ssh(host.ssh, `mkdir -p '${path.dirname(host.dest)}'`)).code !== 0) return yield* giveUp(`cannot create ${path.dirname(host.dest)}`)
      if ((yield* ssh(host.ssh, `cat > '${tmp}'`, source.text)).code !== 0) return yield* giveUp(`copying to ${tmp} failed`)
      if ((yield* remoteSha(host, tmp)) !== source.sha) return yield* giveUp(`${tmp} did not arrive whole`)
      // One command, so no gate starts between the last look at its lock and the rename.
      const swap = yield* ssh(
        host.ssh,
        `if ${gateRuns}; then exit 75; fi; if [ -e '${host.dest}' ]; then cp -p '${host.dest}' '${host.dest}.bak-${stamp}' || exit 1; fi; mv -f '${tmp}' '${host.dest}'`,
      )
      if (swap.code === 75) {
        yield* ssh(host.ssh, `rm -f '${tmp}'`)
        yield* Console.log(`skip ${host.name}: a gate started on it during the copy (${lock})`)
        return 'busy'
      }
      if (swap.code !== 0) return yield* giveUp('keeping the old copy or the rename failed')
      const sha = yield* remoteSha(host)
      if (sha === '') {
        yield* Console.log(`fail ${host.name}: cannot read the sha256 of ${host.dest}`)
        return 'fail'
      }
      if (sha !== source.sha) {
        yield* Console.log(`${host.name}: ${sha} MISMATCH (main ${source.sha})`)
        return 'fail'
      }
      yield* Console.log(`${host.name}: ${sha} OK`)

      return 'ok'
    })

  for (const source of sources.values()) yield* Console.log(`main: ${source.sha} (${source.from})`)
  let failed = false
  const pending = new Map<string, Target>()
  const running = yield* runningHosts
  for (const target of targets) {
    const { host } = target
    const held = yield* busy(host, running)
    if (Option.isNone(held)) {
      if ((yield* deployHost(target, running)) === 'fail') failed = true
      continue
    }
    yield* Console.log(`skip ${host.name}: ${held.value.why}`)
    if (whenIdle && held.value.kind === 'batch') pending.set(host.name, target)
  }
  if (pending.size > 0) {
    yield* Console.log(
      `waiting for ${[...pending.keys()].join(', ')} (poll ${String(Math.round(pollMs / 1000))}s, max ${String(Math.round(maxWaitMs / 60_000))} min): deploy at its next gap`,
    )
    const deadline = (yield* Clock.currentTimeMillis) + maxWaitMs
    while (pending.size > 0 && (yield* Clock.currentTimeMillis) < deadline) {
      yield* Effect.sleep(pollMs)
      const now = yield* runningHosts
      for (const target of pending.values()) {
        const { host } = target
        const held = yield* busy(host, now)
        if (Option.isSome(held) && held.value.kind === 'batch') continue
        pending.delete(host.name)
        if (Option.isSome(held)) {
          yield* Console.log(`skip ${host.name}: ${held.value.why}`)
          continue
        }
        yield* Console.log(`${host.name}: idle, deploying`)
        const result = yield* deployHost(target, now)
        if (result === 'busy') pending.set(host.name, target)
        else if (result === 'fail') failed = true
      }
    }
    for (const { host } of pending.values()) {
      yield* Console.log(`skip ${host.name}: still busy after ${String(Math.round(maxWaitMs / 60_000))} min (--when-idle)`)
      failed = true
    }
  }

  return failed ? 1 : 0
})

if (import.meta.main) {
  NodeRuntime.runMain(
    program.pipe(
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.map(code => {
        process.exitCode = code
      }),
    ),
  )
}
