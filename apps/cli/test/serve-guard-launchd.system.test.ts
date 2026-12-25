import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Host } from '@notrecode/host'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Clock, Console, Effect, FileSystem, Option, Path, Result, Schedule, Schema } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { CommandLine } from 'effect/process'
import { serveGuardJob } from '../src/commands/serve-guard.ts'
import { lastServe } from '../src/last-serve.ts'
import { programWords } from '../src/node-flags.ts'
import { serveGuard } from '../src/serve-guard.ts'
import { spawnServe } from '../src/serve-successor.ts'
import { served } from '../src/served.ts'

/**
 * plans/17 SEC3, the macOS half: the job `notre serve install` writes, read by Apple's own parser and, behind
 * `NOTRECODE_SERVE_INSTALL_LIVE=1`, run by the real launchd. That case kills a real `notre serve` on a scratch home and
 * waits for the one the guard starts. The guard is installed from a fresh login shell with an emptied environment, as a
 * person's Terminal has it. It uses a label of its own, never writes to `~/Library/LaunchAgents`, binds 127.0.0.1 and
 * puts a stand-in for `osascript` first in the job's PATH, so nothing shows on the screen. What the guard decides is
 * `serve-guard.test.ts`'s to prove.
 */

const darwin = globalThis.process.platform === 'darwin'
const main = new URL('../src/main.ts', import.meta.url).pathname
const optedIn = globalThis.process.env.NOTRECODE_SERVE_INSTALL_LIVE === '1'

const Job = Schema.fromJsonString(
  Schema.Struct({
    Label: Schema.String,
    ProgramArguments: Schema.Array(Schema.String),
    EnvironmentVariables: Schema.Record(Schema.String, Schema.String),
    StandardOutPath: Schema.String,
    StartInterval: Schema.Int,
    AbandonProcessGroup: Schema.Boolean,
  }),
)

const run = (command: string, args: ReadonlyArray<string>) => captureProcess({ command, args, timeout: '20 seconds', maxBytes: 200_000 })

/** The generated job under a label nothing else on this Mac has. */
const trialJob = (options: Parameters<typeof serveGuardJob.plist>[0]) => {
  const label = `dev.notrecode.guard-proof.${WallClock.randomId().slice(0, 8)}`

  return { label, text: serveGuardJob.plist(options).replaceAll(serveGuard.label, label) }
}

/**
 * Notes what macOS made of the process it runs in, then becomes the program it was given: its pid, whether it is in the
 * background class, its disk class (3 is throttled), its priority and the names of its variables, never their values.
 */
const probe = `my $out = shift;
my $disk = pack('i3', 0, 0, 0);
syscall(322, 1, $disk);
open(my $file, '>>', $out) or die;
print $file join("\\t", $$, syscall(100, 4, 0) + 0, (unpack('i3', $disk))[2], getpriority(0, 0) + 0, join(' ', sort keys %ENV)), "\\n";
close $file;
exec { $ARGV[0] } @ARGV;
`
const quoted = (word: string) => Result.getOrThrow(CommandLine.quote(word, { format: 'posix' }))

const answers = (url: string) =>
  HttpClient.get(`${url}/health`).pipe(
    Effect.map(response => response.status === 200),
    Effect.orElseSucceed(() => false),
    Effect.provide(FetchHttpClient.layer),
  )

describe.skipIf(!darwin)('the launchd job of the guard', () => {
  it.live(
    'reads back under plutil as it was meant, with spaces and & intact',
    () =>
      Effect.gen(function* () {
        const { root } = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = path.join(root, 'home & data')
        const { label, text } = trialJob({ home, searchPath: '/opt/a & b/bin:/usr/bin' })
        const file = path.join(root, 'job.plist')
        yield* fs.writeFileString(file, text)
        const decoded = yield* run('plutil', ['-convert', 'json', '-o', '-', file])
        const job = Schema.decodeUnknownSync(Job)(decoded.stdout)
        assert.strictEqual(job.Label, label)
        assert.deepStrictEqual(job.ProgramArguments, ['/bin/sh', '-c', serveGuard.script])
        assert.deepStrictEqual(job.EnvironmentVariables, { NOTRECODE_HOME: home, PATH: '/opt/a & b/bin:/usr/bin' })
        assert.strictEqual(job.StandardOutPath, `${home}/logs/serve.log`)
        assert.strictEqual(job.StartInterval, serveGuard.interval)
        assert.isTrue(job.AbandonProcessGroup, 'launchd would end the server it started when the job ends')

        yield* fs.writeFileString(file, text.replace('&amp;', '&'))
        assert.notStrictEqual((yield* run('plutil', ['-lint', file])).exitCode, 0, 'plutil takes an unescaped `&`, so the reading above proves nothing')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    30_000,
  )

  it.live.skipIf(!optedIn)(
    'starts a killed server again at normal priority, and that server outlives the job',
    () =>
      Effect.gen(function* () {
        const { root } = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const home = path.join(root, 'home & data')
        const project = path.join(root, 'my project')
        yield* Effect.forEach([path.join(home, 'logs'), path.join(home, 'servers'), project], each => fs.makeDirectory(each, { recursive: true }))
        const inherited = yield* host.env
        // The server ends with the test run also when the run is killed.
        const owner = inherited['NOTRECODE_TEST_OWNER_PID'] ?? String(host.pid)
        const until = <A, E, R>(probe: Effect.Effect<A, E, R>, holds: (value: A) => boolean, seconds: number) =>
          probe.pipe(Effect.repeat({ schedule: Schedule.spaced('250 millis'), until: holds }), Effect.timeout(seconds * 1000))
        /** The server of this home that answers, other than `not`. */
        const serving = (not: number | undefined, seconds: number) =>
          until(
            Effect.gen(function* () {
              const record = Option.getOrUndefined(yield* served.recorded(home))

              return record !== undefined && record.pid !== not && (yield* answers(record.url)) ? record : undefined
            }),
            record => record !== undefined,
            seconds,
          ).pipe(Effect.flatMap(record => Effect.fromNullishOr(record)))
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const pid = Option.getOrUndefined(yield* served.holder(home))
            if (pid === undefined || !(yield* host.isAlive(pid))) return
            yield* host.signal({ pid, signal: 'SIGTERM' })
            yield* until(host.isAlive(pid), lives => !lives, 20).pipe(Effect.catch(() => host.signal({ pid, signal: 'SIGKILL' })))
          }).pipe(Effect.ignore),
        )

        // `serveProgram` names the program that asks, which is the test runner here.
        const program = Result.getOrThrow(CommandLine.join([...programWords({ execPath: host.execPath, script: main })], { format: 'posix' }))
        const probeFile = path.join(root, 'probe.pl')
        const noted = path.join(root, 'noted')
        yield* fs.writeFileString(probeFile, probe)
        const probed = (command: string) => `/usr/bin/perl ${quoted(probeFile)} ${quoted(noted)} ${command}`
        const seen = Effect.fn(function* (pid: number) {
          const lines = (yield* fs.readFileString(noted)).trim().split('\n')
          const [, background, disk, nice, names] = lines.map(line => line.split('\t')).findLast(line => line[0] === String(pid)) ?? []
          const scheduler = (yield* run('ps', ['-o', 'pri=', '-p', String(pid)])).stdout.trim()

          return { background, disk, nice, scheduler: Number(scheduler), names: (names ?? '').split(' ') }
        })
        // The probe tells a slowed process from a normal one.
        yield* run('/usr/sbin/taskpolicy', ['-b', '-d', 'throttle', '/usr/bin/perl', probeFile, noted, '/usr/bin/true'])
        assert.match(yield* fs.readFileString(noted), /^\d+\t1\t3\t/u)

        const scratchNames = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: project, NOTRECODE_OPEN: '0', NOTRECODE_TEST_OWNER_PID: owner }
        const person = { HOME: inherited['HOME'] ?? '', USER: (yield* run('id', ['-un'])).stdout.trim(), TERM: 'xterm-256color' }
        const assignments = Object.entries({ ...person, ...scratchNames }).map(([name, value]) => quoted(`${name}=${value}`))
        /** `command` as the person's own login shell runs it, with nothing of this process's environment. */
        const fromLoginShell = (command: string) => `/usr/bin/env -i ${assignments.join(' ')} /bin/zsh -lic 'exec "$@"' zsh ${command}`

        yield* spawnServe({
          home,
          program: fromLoginShell(probed(program)),
          args: ['serve', '--host', '127.0.0.1', '--port', '0', '--no-hot'],
          cwd: project,
          env: {},
          startedBy: undefined,
        })
        const first = yield* serving(undefined, 120)
        const kept = yield* Effect.fromOption(yield* lastServe.read(home))
        assert.strictEqual(kept.host, '127.0.0.1')
        yield* lastServe.write(home, { ...kept, program: probed(kept.program) })

        const agents = path.join(root, 'agents')
        const installed = yield* run('/bin/sh', ['-c', `exec ${fromLoginShell(program)} serve install --dir ${quoted(agents)}`])
        assert.strictEqual(installed.exitCode, 0, installed.stderr)
        const written = yield* fs.readFileString(path.join(agents, `${serveGuard.label}.plist`))
        const read = yield* run('plutil', ['-convert', 'json', '-o', '-', path.join(agents, `${serveGuard.label}.plist`)])
        const folders = (Schema.decodeUnknownSync(Job)(read.stdout).EnvironmentVariables['PATH'] ?? '').split(':')
        const holding = (name: string) =>
          Effect.filter(folders, folder => fs.exists(path.join(folder, name)).pipe(Effect.orElseSucceed(() => false))).pipe(Effect.map(found => found[0]))
        const programs = yield* Effect.forEach(['notre', 'node', 'claude', 'codex', 'jj', 'git'], name =>
          holding(name).pipe(Effect.map(folder => `${name}: ${folder ?? 'NOT FOUND'}`)),
        )
        yield* Console.log(['PATH the guard keeps:', ...folders, 'finds', ...programs].join('\n  '))
        assert.isDefined(yield* holding('notre'))
        assert.isDefined(yield* holding('node'))
        assert.deepStrictEqual(
          folders.filter(folder => /\/\.notrecode\/|\/ai-accounts\/|node_modules|-threads\//u.test(folder) || folder.startsWith(root)),
          [],
          'a folder of an agent session or a workspace',
        )

        const stubs = path.join(root, 'stubs')
        const notified = path.join(root, 'notified')
        yield* fs.makeDirectory(stubs)
        yield* fs.writeFileString(path.join(stubs, 'osascript'), `#!/bin/sh\necho asked >> ${quoted(notified)}\n`, { mode: 0o755 })
        const label = `dev.notrecode.guard-proof.${WallClock.randomId().slice(0, 8)}`
        const text = written
          .replaceAll(serveGuard.label, label)
          .replace(/(<key>PATH<\/key>\s*<string>)/u, `$1${serveGuard.xmlEscape(stubs)}:`)
          .replace(
            /(<key>EnvironmentVariables<\/key>\s*<dict>)/u,
            `$1<key>NOTRECODE_OPEN</key><string>0</string><key>NOTRECODE_TEST_OWNER_PID</key><string>${owner}</string>`,
          )
        const file = path.join(root, `${label}.plist`)
        yield* fs.writeFileString(file, text)
        const job = { launchctl: 'launchctl', label, file }
        // Added after the server's finalizer, so it runs before it: no guard is left to start another server.
        yield* Effect.addFinalizer(() => serveGuardJob.unload(job).pipe(Effect.ignore))
        yield* serveGuardJob.load(job)
        yield* until(fs.exists(path.join(home, 'servers', 'guard-answered')), found => found, 20)
        const byShell = yield* seen(first.pid)

        const crashedAt = yield* Clock.currentTimeMillis
        yield* host.signal({ pid: first.pid, signal: 'SIGKILL' })
        const second = yield* serving(first.pid, 200)
        const seconds = Math.round(((yield* Clock.currentTimeMillis) - crashedAt) / 1000)
        assert.strictEqual(second.startedBy, 'guard')
        assert.strictEqual(second.url, first.url, 'it serves the address the last one had')
        assert.notInclude(
          yield* fs.readFileString(path.join(home, 'logs', 'serve.log')).pipe(Effect.map(log => log.slice(log.indexOf('started a new one')))),
          '#login=',
        )
        const niceness = yield* host.niceness(second.pid)
        assert.strictEqual(niceness, 0)
        const byGuard = yield* seen(second.pid)
        yield* Console.log(
          [
            `crash to answer: ${String(seconds)} s`,
            ...[['shell', byShell] as const, ['guard', byGuard] as const].map(
              ([by, each]) =>
                `${by}: background=${String(each.background)} disk=${String(each.disk)} nice=${String(each.nice)} scheduler=${String(each.scheduler)}`,
            ),
            `only the shell's server has: ${byShell.names.filter(name => !byGuard.names.includes(name)).join(' ')}`,
            `only the guard's server has: ${byGuard.names.filter(name => !byShell.names.includes(name)).join(' ')}`,
          ].join('\n'),
        )
        assert.deepStrictEqual([byGuard.background, byGuard.disk], ['0', '0'], 'macOS slows the server the guard started')
        assert.isAtLeast(byGuard.scheduler, 31, 'below the priority of a normal process')
        assert.isFalse(yield* fs.exists(notified), 'a notification was asked for')

        const uid = (yield* run('id', ['-u'])).stdout.trim()
        const printed = run('launchctl', ['print', `gui/${uid}/${label}`])
        yield* until(printed, result => /^\s*state = not running$/mu.test(result.stdout), 40)
        assert.isTrue(yield* answers(second.url), 'the server ended with the job that started it')
        yield* serveGuardJob.unload(job)
        assert.notStrictEqual((yield* printed).exitCode, 0, 'launchd still knows the job')
        assert.isTrue(yield* answers(second.url), 'the server ended when the guard was taken away')

        yield* recordOutput({
          directory: 'apps/cli/artifacts',
          name: 'serve-guard-launchd',
          command: 'NOTRECODE_SERVE_INSTALL_LIVE=1 pnpm exec vitest run apps/cli/test/serve-guard-launchd.system.test.ts',
          text: [
            'kill -9 of a real `notre serve`, with the guard loaded in the real launchd under a label of its own',
            `a new server answered on the same address after ${String(seconds)} s`,
            `its priority (nice): ${String(niceness)}; not in the background class, its disk reads and writes not throttled`,
            'the guard was installed from a login shell with an emptied environment, and its PATH finds `notre` and `node`',
            'it still answered after the job ended, and after the job was taken out of launchd',
            '',
          ].join('\n'),
          replace: [[root, '<scratch>']],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // The guard waits a minute before it acts and looks every 30 seconds, and a real server boots twice: about two minutes.
    500_000,
  )
})
