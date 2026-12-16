import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Stdio } from 'effect'
import { envString, loadLanderVars } from './lander-config.ts'
import { Runner, ToolExit } from './runner.ts'
import { ShardPlan } from './shard-plan.ts'

/**
 * `node tooling/land-shard/rerun-alone.ts <tree> <out-log> <file>...` — reruns the test files a landing gate found newly
 * red, alone (one worker), on the least-loaded fleet host instead of the loaded lander. Up to `$RERUN_TRIES` completed
 * runs, each on the next least-loaded host; the second runs only what the first left red, so a test is red in `<out-log>`
 * only when it failed on every try. A host that answers without Vitest's summary (unreachable, install failure, OOM)
 * does not count as a try.
 *
 * Hosts: `$SHARD_HOSTS_FILE` (or `LANDER_SHARD_HOSTS` of `LANDER_CONFIG`), shard-unit.ts's table, ranked by load1 /
 * cores, skipping unreachable hosts and those under 2 GB free. Remote hosts get `<tree>` by rsync into
 * `<SHARD_REMOTE_ROOT>/rerun-alone` (or `RERUN_DIR`) and install from its lockfile.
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

const joinNote = (note: string, part: string) => (note === '' ? part : `${note}; ${part}`)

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
  const dir = values['RERUN_DIR'] || (remoteRoot === '' ? '' : `${remoteRoot}/rerun-alone`)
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

  const localLoad = Effect.gen(function* () {
    const configured = yield* envString('RERUN_LOCAL_LOAD')
    if (configured !== '') return configured
    const sysctl = yield* Runner.capture({ command: 'sysctl', args: ['-n', 'vm.loadavg'] })
    if (sysctl.code === 0) {
      const fields = sysctl.stdout.trim().split(/\s+/u).filter(Boolean)
      return fields[1] ?? ''
    }
    const line = (yield* readText('/proc/loadavg')).trim()

    return line.split(/\s+/u)[0] ?? ''
  })

  const skipped: Array<string> = []
  const rank: Array<{ readonly score: number; readonly name: string; readonly target: string; readonly port: string }> = []
  for (const line of hostsText.split('\n')) {
    const fields = line.trim().split(/\s+/u).filter(Boolean)
    if (fields.length === 0) continue
    const name = fields[0] ?? ''
    if (name.startsWith('#')) continue
    const target = fields[1] ?? ''
    const port = fields[2] ?? ''
    const cores = Number(fields[3] ?? '1')
    let load = ''
    let mem = '999'
    if (target === 'local') {
      load = yield* localLoad
    } else {
      const answer = yield* Runner.capture({ command: 'ssh', args: rsshArgs(target, port, loadCommand) })
      const answers = answer.stdout.trim().split(/\s+/u).filter(Boolean)
      load = answers[0] ?? ''
      mem = answers[1] ?? '0'
      if (load === '') {
        skipped.push(`skip ${name} unreachable`)
        continue
      }
    }
    if (Number(mem.split('.')[0] ?? '0') < 2) {
      skipped.push(`skip ${name} mem-${mem}G`)
      continue
    }
    const score = Number(load) / (cores > 0 ? cores : 1)
    rank.push({ score, name, target, port })
  }
  const rankText = (entry: (typeof rank)[number]) => `${entry.score.toFixed(3)} ${entry.name} ${entry.target} ${entry.port}`
  rank.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score
    const left = rankText(a)
    const right = rankText(b)
    return left < right ? -1 : left > right ? 1 : 0
  })
  let note = skipped.join(';')
  if (rank.length === 0) {
    const reason = `no host reachable${note === '' ? '' : `: ${note}`}`
    yield* writeText(out, `rerun-alone: ${reason}\n`)
    yield* Console.log(`RERAN none (${reason})`)

    return yield* new ToolExit({ code: 75 })
  }

  const runOn = (entry: (typeof rank)[number], log: string, runFiles: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (entry.target === 'local') {
        return yield* Runner.toFile({
          command: 'pnpm',
          args: ['exec', 'vitest', 'run', '--maxWorkers=1', ...runFiles],
          cwd: tree,
          timeout: { seconds: timeoutSeconds, available: hasTimeout },
          file: log,
        })
      }
      const sshE = sshCommand(entry.port)
      const shippedCode = yield* Runner.toFile({
        command: 'rsync',
        args: [
          '-a',
          '--delete',
          '-e',
          sshE,
          '--exclude',
          'node_modules',
          '--exclude',
          '.git',
          '--exclude',
          'dist',
          '--exclude',
          'dist.next',
          '--exclude',
          'dist.prev',
          '--exclude',
          '.tmp',
          '--exclude',
          '.runtime',
          '--exclude',
          '.turbo',
          '--exclude',
          '.alchemy',
          '--exclude',
          '*.tsbuildinfo',
          `${tree}/`,
          `${entry.target}:${dir}/`,
        ],
        file: log,
      })
      const shipped = shippedCode === 24 ? 0 : shippedCode
      if (shipped !== 0) {
        yield* writeText(log, 'rerun-alone: shipping the tree failed\n', true)

        return 75
      }
      const install = yield* Runner.toFile({
        command: 'ssh',
        args: rsshArgs(
          entry.target,
          entry.port,
          `${rpath}; cd ${dir} && git init -q 2>/dev/null; timeout 900 pnpm install --frozen-lockfile --prefer-offline >.rerun-alone.install.log 2>&1`,
        ),
        file: log,
        append: true,
      })
      if (install !== 0) {
        yield* writeText(log, 'rerun-alone: install failed\n', true)

        return 75
      }

      return yield* Runner.toFile({
        command: 'ssh',
        args: rsshArgs(
          entry.target,
          entry.port,
          `${rpath}; cd ${dir} && timeout ${String(timeoutSeconds)} pnpm exec vitest run --maxWorkers=1 ${runFiles.join(' ')}`,
        ),
        file: log,
      })
    })

  let remaining: ReadonlyArray<string> = files
  let tries = 0
  const reran: Array<string> = []
  let lastLog = ''
  let lastRc = 75
  let index = 0
  for (const entry of [...rank, ...rank]) {
    if (tries >= triesLimit) break
    index += 1
    const log = `${out}.${String(index)}-${entry.name}`
    const rc = yield* runOn(entry, log, remaining)
    if (!ShardPlan.complete({ log: yield* readText(log), expected: remaining.length })) {
      note = joinNote(note, `${entry.name} gave no summary (rc ${String(rc)})`)
      continue
    }
    tries += 1
    reran.push(entry.name)
    lastLog = log
    lastRc = rc
    if (rc === 0) break
    const stillRed = new Set(remaining)
    const red = failingFiles(yield* readText(log)).filter(file => stillRed.has(file))
    if (red.length === 0) break
    remaining = red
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
