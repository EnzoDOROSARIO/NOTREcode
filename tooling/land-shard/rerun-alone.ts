import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Fiber, FileSystem, Stdio } from 'effect'
import { envString, loadLanderVars } from './lander-config.ts'
import { Runner, ToolExit } from './runner.ts'
import { ShardPlan } from './shard-plan.ts'

/**
 * `node tooling/land-shard/rerun-alone.ts <tree> <out-log> <file>...` — reruns the test files a landing gate found newly
 * red, alone (one worker). Up to `$RERUN_TRIES` completed runs, each on another host; the second runs only what the first
 * left red, so a test is red in `<out-log>` only when it failed on every try: a failure of this loaded host alone refuses
 * nothing. A host that answers without Vitest's summary (unreachable, install failure, OOM) does not count as a try.
 *
 * This host tries first, because its tree is installed and the gate's steps are over: shipping and installing it elsewhere
 * took 21 s at the median and 60 s at p90 before a run of 4 s (38 gates, 2026-12-21 to 2026-12-23). Meanwhile the others
 * are probed and the least loaded one gets the tree, so the second try starts at once.
 *
 * Hosts: `$SHARD_HOSTS_FILE` (or `LANDER_SHARD_HOSTS` of `LANDER_CONFIG`), shard-unit.ts's table; the remote ones are
 * ranked by load1 / cores, skipping unreachable hosts and those under 2 GB free. They get `<tree>` by rsync into
 * `<SHARD_REMOTE_ROOT>/shard-lander` (or `RERUN_DIR`) and install from its lockfile: the folder the gate's own shard just
 * used, so both find nothing to do when that host had a shard.
 *
 * Prints one line, `RERAN <host>[,<host>]` (`RERAN none (<why>)` when no host completed a run). Exit 0: every file passed
 * on some try; 1: a test failed on every try; 75: no host completed a run (`<out-log>` then names no test, so the caller
 * keeps every failure).
 */

const configKeys = [
  'SHARD_HOSTS_FILE',
  'SHARD_REMOTE_ROOT',
  'SHARD_REMOTE_PATH',
  'SHARD_REMOTE_TMP',
  'LANDER_SHARD_HOSTS',
  'LANDER_SHARD_REMOTE_ROOT',
  'LANDER_SHARD_REMOTE_PATH',
  'LANDER_SHARD_REMOTE_TMP',
  'RERUN_DIR',
]

const usage = 'usage: rerun-alone.ts <tree> <out-log> <file>...'

const loadCommand = 'echo $(cut -d" " -f1 /proc/loadavg) $(awk "/MemAvailable/{print int(\\$2/1048576)}" /proc/meminfo)'

const failingFiles = (text: string): ReadonlyArray<string> =>
  ShardPlan.stripAnsi(text)
    .split('\n')
    .filter(line => line.startsWith(' FAIL '))
    .map(line =>
      line
        .replace(/^ FAIL +(?:[|]?[a-z]+[|]? +)?/u, '')
        .replace(/ > .*$/u, '')
        .replace(/ +\[ .* \]$/u, '')
        .replace(/ +[0-9]+ms$/u, ''),
    )
    .filter(line => /\.test\.[cm]?[jt]sx?$/u.test(line))
    .sort()
    .filter((line, index, all) => index === 0 || all[index - 1] !== line)

const joinNote = (note: string, part: string) => [note, part].filter(text => text !== '').join('; ')

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = yield* (yield* Stdio.Stdio).args
  const treeArg = args[0]
  const out = args[1]
  if (treeArg === undefined || out === undefined) {
    yield* Console.error(usage)

    return yield* new ToolExit({ code: 64 })
  }
  const files = args.slice(2)
  const writeText = (file: string, text: string, append = false) => {
    const options = append ? { flag: 'a' as const } : { flag: 'w' as const }
    return fs.writeFileString(file, text, options).pipe(Effect.catchTag('PlatformError', error => Console.error(error.message).pipe(Effect.asVoid)))
  }
  const readText = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))

  if (files.length === 0) {
    yield* writeText(out, '')
    yield* Console.log('RERAN none (no file to rerun)')

    return
  }

  const { configWhy, values } = yield* loadLanderVars({ keys: configKeys })
  const hostsFile = values['SHARD_HOSTS_FILE'] || values['LANDER_SHARD_HOSTS'] || ''
  const remoteRoot = values['SHARD_REMOTE_ROOT'] || values['LANDER_SHARD_REMOTE_ROOT'] || ''
  const remotePath = values['SHARD_REMOTE_PATH'] || values['LANDER_SHARD_REMOTE_PATH'] || ''
  const remoteTmp = values['SHARD_REMOTE_TMP'] || values['LANDER_SHARD_REMOTE_TMP'] || ''
  const dir = values['RERUN_DIR'] || (remoteRoot === '' ? '' : `${remoteRoot}/shard-lander`)
  const hostsText = hostsFile === '' ? '' : yield* readText(hostsFile)
  const remoteHosts = hostsText.split('\n').some(line => {
    const fields = line.trim().split(/\s+/u).filter(Boolean)
    if (fields.length === 0) return false
    if ((fields[0] ?? '').startsWith('#')) return false
    return fields[1] !== 'local'
  })
  let why = configWhy
  if (why === '' && hostsFile === '') why = 'no SHARD_HOSTS_FILE (LANDER_SHARD_HOSTS)'
  if (why === '' && !(yield* exists(hostsFile))) why = `the shard hosts file ${hostsFile} does not exist`
  if (why === '' && dir === '' && remoteHosts) why = `${hostsFile} lists a remote host but there is no SHARD_REMOTE_ROOT (LANDER_SHARD_REMOTE_ROOT)`
  if (why !== '') {
    const message = `missing config: ${why}; write this host's lander.conf with node tooling/land-queue/setup-lander.ts and pass LANDER_CONFIG=<path>`
    yield* writeText(out, `rerun-alone: ${message}\n`)
    yield* Console.log(`RERAN none (${message})`)

    return yield* new ToolExit({ code: 75 })
  }

  const triesLimit = Number(yield* envString('RERUN_TRIES', '2'))
  const timeoutSeconds = Number(yield* envString('RERUN_TIMEOUT', '900'))
  const hasTimeout = yield* Runner.detectTimeout
  const tree = yield* fs
    .realPath(treeArg)
    .pipe(
      Effect.catchTag('PlatformError', error => Console.error(`rerun-alone: ${error.message}`).pipe(Effect.andThen(Effect.fail(new ToolExit({ code: 64 }))))),
    )
  const rpath = `${remotePath !== '' ? `export PATH="${remotePath}":$PATH; ` : ''}${remoteTmp !== '' ? `mkdir -p "${remoteTmp}" && export TMPDIR=$(cd "${remoteTmp}" && pwd); ` : ''}true`
  const sshCommand = (port: string) => `ssh -p ${port} -o ConnectTimeout=6 -o BatchMode=yes`
  const rsshArgs = (target: string, port: string, script: string) => [
    '-n',
    '-o',
    'ConnectTimeout=6',
    '-o',
    'BatchMode=yes',
    '-o',
    'ServerAliveInterval=30',
    '-p',
    port,
    target,
    script,
  ]

  interface Host {
    readonly name: string
    readonly target: string
    readonly port: string
    readonly score: number
  }
  const table = hostsText
    .split('\n')
    .map(line => line.trim().split(/\s+/u))
    .filter(fields => fields.length > 1 && !(fields[0] ?? '').startsWith('#'))
    .map(fields => ({ name: fields[0] ?? '', target: fields[1] ?? '', port: fields[2] ?? '', cores: Number(fields[3] ?? '1') || 1 }))
  const locals: ReadonlyArray<Host> = table.filter(host => host.target === 'local').map(host => ({ ...host, score: 0 }))

  const probe = (host: (typeof table)[number]) =>
    Runner.capture({ command: 'ssh', args: rsshArgs(host.target, host.port, loadCommand) }).pipe(
      Effect.map(({ stdout }) => {
        const [load = '', memory = '0'] = stdout.trim().split(/\s+/u)
        if (load === '') return { host: undefined, skip: `skip ${host.name} unreachable` }
        if (Number(memory) < 2) return { host: undefined, skip: `skip ${host.name} mem-${memory}G` }

        return { host: { ...host, score: Number(load) / host.cores }, skip: undefined }
      }),
    )

  /** Ships the tree and installs it there: 0, or 75 when the host cannot run it. */
  const prepare = (host: Host) =>
    Effect.gen(function* () {
      const log = `${out}.prepare-${host.name}`
      const excludes = ['node_modules', '.git', 'dist', 'dist.next', 'dist.prev', '.tmp', '.runtime', '.turbo', '.alchemy', '*.tsbuildinfo']
      const shipped = yield* Runner.toFile({
        command: 'rsync',
        args: ['-a', '--delete', '-e', sshCommand(host.port), ...excludes.flatMap(name => ['--exclude', name]), `${tree}/`, `${host.target}:${dir}/`],
        file: log,
      })
      if (shipped !== 0 && shipped !== 24) {
        yield* writeText(log, 'rerun-alone: shipping the tree failed\n', true)

        return 75
      }
      const install = yield* Runner.toFile({
        command: 'ssh',
        args: rsshArgs(
          host.target,
          host.port,
          `${rpath}; cd ${dir} && git init -q 2>/dev/null; timeout 900 pnpm install --frozen-lockfile --prefer-offline >.rerun-alone.install.log 2>&1`,
        ),
        file: log,
        append: true,
      })
      if (install === 0) return 0
      yield* writeText(log, 'rerun-alone: install failed\n', true)

      return 75
    })

  const runOn = (host: Host, log: string, runFiles: ReadonlyArray<string>) =>
    host.target === 'local'
      ? Runner.toFile({
          command: 'pnpm',
          args: ['exec', 'vitest', 'run', '--maxWorkers=1', ...runFiles],
          cwd: tree,
          timeout: { seconds: timeoutSeconds, available: hasTimeout },
          file: log,
        })
      : Runner.toFile({
          command: 'ssh',
          args: rsshArgs(
            host.target,
            host.port,
            `${rpath}; cd ${dir} && timeout ${String(timeoutSeconds)} pnpm exec vitest run --maxWorkers=1 ${runFiles.join(' ')}`,
          ),
          file: log,
        })

  /** The remote hosts, least loaded first, and what preparing the first one answered. */
  const elsewhere = yield* Effect.forkChild(
    Effect.gen(function* () {
      const probes = yield* Effect.forEach(
        table.filter(host => host.target !== 'local'),
        probe,
        { concurrency: 'unbounded' },
      )
      const ranked = probes.flatMap(({ host }) => (host === undefined ? [] : [host])).toSorted((a, b) => a.score - b.score || a.name.localeCompare(b.name))
      const best = ranked[0]

      return {
        ranked,
        skipped: probes.flatMap(({ skip }) => (skip === undefined ? [] : [skip])).join(';'),
        prepared: best === undefined ? 75 : yield* prepare(best),
      }
    }),
  )

  let remaining: ReadonlyArray<string> = files
  let note = ''
  const reran: Array<string> = []
  let lastLog = ''
  let lastRc = 75
  let index = 0
  /** One try: true when nothing is left to rerun. A run without Vitest's summary is no try. */
  const attempt = Effect.fnUntraced(function* (host: Host, prepared: number) {
    index += 1
    const log = `${out}.${String(index)}-${host.name}`
    yield* writeText(log, '')
    const rc = prepared === 0 ? yield* runOn(host, log, remaining) : prepared
    if (!ShardPlan.complete({ log: yield* readText(log), expected: remaining.length })) {
      note = joinNote(note, `${host.name} gave no summary (rc ${String(rc)})`)

      return false
    }
    reran.push(host.name)
    lastLog = log
    lastRc = rc
    if (rc === 0) return true
    const stillRed = new Set(remaining)
    const red = failingFiles(yield* readText(log)).filter(file => stillRed.has(file))
    if (red.length > 0) remaining = red

    return red.length === 0
  })

  let done = false
  for (const host of locals) if (!done && reran.length < triesLimit) done = yield* attempt(host, 0)
  if (done || reran.length >= triesLimit) yield* Fiber.interrupt(elsewhere)
  else {
    const { ranked, skipped, prepared } = yield* Fiber.join(elsewhere)
    note = joinNote(note, skipped)
    for (const [place, host] of [...ranked, ...locals, ...ranked].entries()) {
      if (done || reran.length >= triesLimit) break
      const ready = host.target === 'local' ? 0 : place === 0 ? prepared : yield* prepare(host)
      done = yield* attempt(host, ready)
    }
  }
  if (lastLog === '') {
    yield* writeText(out, `rerun-alone: no host completed a run (${note})\n`)
    yield* Console.log(`RERAN none (${note})`)

    return yield* new ToolExit({ code: 75 })
  }
  yield* fs.copyFile(lastLog, out).pipe(Effect.ignore)
  yield* Console.log(`RERAN ${reran.join(',')}${note === '' ? '' : ` (${note})`}`)
  if (lastRc !== 0) return yield* new ToolExit({ code: 1 })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
