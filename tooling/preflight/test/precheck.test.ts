import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { runProgram } from '../../vitest/run-program.ts'
import { program } from '../precheck.ts'

/**
 * `tooling/preflight/precheck.ts` gates a line on the first idle lander of landq.conf (or the one LANDQ_PRECHECK_HOST
 * names, with LANDQ_PRECHECK_FIRST ordered first), never pushes, passes the lander's verdict through, and says so when
 * no lander is idle (2026-12-07). The cases run its program in this process; one is a real start.
 */

const script = new URL('../precheck.ts', import.meta.url).pathname
const repoRoot = new URL('../../..', import.meta.url).pathname

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-precheck-' })
  const bin = path.join(dir, 'bin')
  yield* fs.makeDirectory(bin)
  yield* fs.writeFileString(path.join(bin, 'hostname'), '#!/usr/bin/env bash\necho stub-precheck-host\n')
  yield* fs.chmod(path.join(bin, 'hostname'), 0o755)
  const sshScript = `#!/usr/bin/env bash
T='${dir}'
host=""
for a in "$@"; do case "$a" in -*|*=*) ;; *) host=$a; break ;; esac; done
cmd="\${*: -1}"
case "$cmd" in
  *land-git.lock*) echo "$host" >>"$T/probed"; [ -f "$T/busy-$host" ] && echo busy || echo idle ;;
  *) echo "$host" >>"$T/ran"; printf '%s\\n' "$cmd" >>"$T/cmds"
     case "$cmd" in
       *green*) echo "precheck: fake"; echo "PRECHECK OK cafebabe"; echo "VERDICT agent-imp-green READY (git batch of 1) cafebabe gate 1m00s precheck=1" ;;
       *) echo "VERDICT agent-imp-red NOT_PUSHED agent-imp-red gate=lint first=nope gate 1m00s" ;;
     esac ;;
esac
`
  yield* fs.writeFileString(path.join(bin, 'ssh'), sshScript)
  yield* fs.chmod(path.join(bin, 'ssh'), 0o755)
  const conf = path.join(dir, 'landq.conf')
  yield* fs.writeFileString(
    conf,
    [
      `fleet=${dir}`,
      'never=spare',
      'host lander-a,config=/c/a.conf,cmd=bash /bin/land-git.sh',
      'host lander-b,config=/c/b.conf,cmd=bash /bin/land-git.sh',
      'host spare,config=/c/spare.conf,cmd=bash /bin/land-git.sh',
      '',
    ].join('\n'),
  )
  const environment = { PATH: `${bin}:${process.env['PATH'] ?? ''}`, LANDQ_CONFIG: conf }
  const run = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
    runProgram(program, { args, cwd: repoRoot, env: { ...environment, ...env } })
  const start = (args: ReadonlyArray<string>) =>
    captureProcess({
      command: process.execPath,
      args: [script, ...args],
      cwd: repoRoot,
      env: environment,
      timeout: '30 seconds',
      maxBytes: 1024 * 1024,
    }).pipe(
      Effect.map(value => ({ code: value.exitCode ?? -1, stdout: value.stdout, stderr: value.stderr })),
      Effect.orElseSucceed(() => ({ code: -1, stdout: '', stderr: 'command did not start' })),
      Effect.provide(NodeServices.layer),
    )
  const read = (name: string) => fs.readFileString(path.join(dir, name)).pipe(Effect.orElseSucceed(() => ''))
  const touch = (name: string) => fs.writeFileString(path.join(dir, name), '')
  const writeConf = (name: string, text: string) => fs.writeFileString(path.join(dir, name), text)

  return { dir, conf, run, start, read, touch, writeConf }
})

describe('precheck', () => {
  it.effect('a green line exits 0 with the precheck verdict and runs the first configured lander as a precheck', () =>
    live(
      Effect.gen(function* () {
        const { run, read } = yield* fixture
        const result = yield* run(['green'])
        assert.strictEqual(result.code, 0, result.stderr)
        assert.include(result.stdout, 'PRECHECK OK cafebabe')
        assert.strictEqual((yield* read('ran')).trim(), 'lander-a')
        assert.include(yield* read('cmds'), 'LAND_PRECHECK=1 LANDER_CONFIG=/c/a.conf bash /bin/land-git.sh green')
      }),
    ),
  )

  it.effect('a refused precheck exits 1 and passes the verdict through', () =>
    live(
      Effect.gen(function* () {
        const { start } = yield* fixture
        const result = yield* start(['red'])
        assert.strictEqual(result.code, 1)
        assert.include(result.stdout, 'VERDICT agent-imp-red NOT_PUSHED ')
      }),
    ),
  )

  it.effect('a busy lander is skipped for the next idle one, and a never-land host is never probed', () =>
    live(
      Effect.gen(function* () {
        const { run, read, touch } = yield* fixture
        yield* touch('busy-lander-a')
        const result = yield* run(['green'])
        assert.strictEqual(result.code, 0, result.stderr)
        assert.strictEqual((yield* read('ran')).trim(), 'lander-b')
        assert.include(result.stderr, 'on lander-b')
        const probed = yield* read('probed')
        assert.include(probed, 'lander-a')
        assert.include(probed, 'lander-b')
        assert.notInclude(probed, 'spare')
      }),
    ),
  )

  it.effect('LANDQ_PRECHECK_HOST forces one lander and refuses a never-land host', () =>
    live(
      Effect.gen(function* () {
        const { run, read } = yield* fixture
        const forced = yield* run(['green'], { LANDQ_PRECHECK_HOST: 'lander-b' })
        assert.strictEqual(forced.code, 0, forced.stderr)
        assert.strictEqual((yield* read('ran')).trim(), 'lander-b')
        const never = yield* run(['green'], { LANDQ_PRECHECK_HOST: 'spare' })
        assert.strictEqual(never.code, 2)
        assert.include(never.stderr, 'not a lander')
      }),
    ),
  )

  it.effect('LANDQ_PRECHECK_FIRST puts one lander ahead of the conf order and refuses an unknown one', () =>
    live(
      Effect.gen(function* () {
        const { run, read } = yield* fixture
        const first = yield* run(['green'], { LANDQ_PRECHECK_FIRST: 'lander-b' })
        assert.strictEqual(first.code, 0, first.stderr)
        assert.strictEqual((yield* read('ran')).trim(), 'lander-b')
        const unknown = yield* run(['green'], { LANDQ_PRECHECK_FIRST: 'nope' })
        assert.strictEqual(unknown.code, 2)
        assert.include(unknown.stderr, 'not a lander')
      }),
    ),
  )

  it.effect('no idle lander exits 2 naming landq.sh status, and no config or branch exits 2 naming the fix', () =>
    live(
      Effect.gen(function* () {
        const { dir, run, touch, writeConf } = yield* fixture
        yield* touch('busy-lander-a')
        yield* touch('busy-lander-b')
        const busy = yield* run(['green'])
        assert.strictEqual(busy.code, 2)
        assert.include(busy.stderr, 'landq.sh status')

        const missing = yield* run(['green'], { LANDQ_CONFIG: `${dir}/absent.conf` })
        assert.strictEqual(missing.code, 2)
        assert.include(missing.stderr, 'setup-lander.ts')

        const noBranch = yield* run([])
        assert.strictEqual(noBranch.code, 2)
        assert.include(noBranch.stderr, 'precheck.ts <branch>')

        yield* writeConf('empty.conf', 'fleet=/tmp/fleet\nnever=spare\n')
        const noHosts = yield* run(['green'], { LANDQ_CONFIG: `${dir}/empty.conf` })
        assert.strictEqual(noHosts.code, 2)
        assert.include(noHosts.stderr, 'has no host lines')
      }),
    ),
  )

  it.effect('a host ssh alias is used for the remote connection while the name stays in messages', () =>
    live(
      Effect.gen(function* () {
        const { dir, run, read, writeConf } = yield* fixture
        const conf = `${dir}/alias.conf`
        yield* writeConf('alias.conf', `fleet=${dir}\nhost alias-l,ssh=elsewhere,config=/c/x.conf,cmd=bash /bin/land-git.sh\n`)
        const result = yield* run(['green'], { LANDQ_CONFIG: conf })
        assert.strictEqual(result.code, 0, result.stderr)
        assert.strictEqual((yield* read('ran')).trim(), 'elsewhere')
        assert.include(result.stderr, 'gating green on alias-l')
        assert.include(yield* read('cmds'), 'LANDER_CONFIG=/c/x.conf bash /bin/land-git.sh green')
      }),
    ),
  )
})
