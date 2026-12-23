import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { runCoded } from '../../vitest/run-program.ts'
import { DeployLanderRules, program } from '../deploy-lander.ts'

/**
 * `tooling/land-queue/deploy-lander.ts` reads hosts only from its environment or landq.conf, so the consumer's drift
 * gate and auto-deploy run from the versioned checkout. Stub `jj` and `ssh` stand in for main@origin and the landers.
 */

const script = new URL('../deploy-lander.ts', import.meta.url).pathname

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const fixture = (input: { readonly source: string; readonly remote: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-deploy-lander-' })
    const bin = path.join(dir, 'bin')
    yield* fs.makeDirectory(bin)
    yield* fs.writeFileString(path.join(dir, 'source.sh'), input.source)
    yield* fs.writeFileString(path.join(dir, 'land-git.sh'), input.remote)
    yield* fs.writeFileString(path.join(bin, 'jj'), `#!/usr/bin/env bash\ncat '${path.join(dir, 'source.sh')}'\n`)
    // ssh <opts…> <host> <command>: `true` answers for every host but "down"; the sha256 command hashes land-git.sh.
    yield* fs.writeFileString(
      path.join(bin, 'ssh'),
      [
        '#!/usr/bin/env bash',
        `echo "$*" >>'${path.join(dir, 'ssh.log')}'`,
        'host=${@: -2:1}; cmd=${@: -1}',
        '[ "$host" = down ] && exit 255',
        `case "$cmd" in *sha256*) if command -v sha256sum >/dev/null; then sha256sum '${path.join(dir, 'land-git.sh')}'; else shasum -a 256 '${path.join(dir, 'land-git.sh')}'; fi ;; true) exit 0 ;; *) exit 1 ;; esac`,
      ].join('\n'),
    )
    yield* fs.chmod(path.join(bin, 'jj'), 0o755)
    yield* fs.chmod(path.join(bin, 'ssh'), 0o755)
    const environment = (hosts: string) => ({
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      LANDER_DEPLOY_REPO: dir,
      LANDER_DEPLOY_FLEET: dir,
      LANDER_DEPLOY_HOSTS: hosts,
      // This test may itself run inside a gate, which holds the real lock.
      LANDER_DEPLOY_LOCK: path.join(dir, 'gate.lock'),
      LANDQ_CONFIG: '',
    })
    const run = (args: ReadonlyArray<string>, hosts: string) => runCoded(Effect.scoped(program), { args, cwd: dir, env: environment(hosts) })
    /** The file started by path, as the queue consumer starts it: its exit code is the one the program answered. */
    const start = (argv: ReadonlyArray<string>, hosts: string) =>
      captureProcess({
        command: process.execPath,
        args: [script, ...argv],
        cwd: dir,
        env: { ...process.env, ...environment(hosts) },
        timeout: '30 seconds',
        maxBytes: 1024 * 1024,
      }).pipe(
        Effect.map(value => ({ code: value.exitCode ?? -1, stdout: value.stdout, stderr: value.stderr })),
        Effect.provide(NodeServices.layer),
      )
    const sshLog = fs.readFileString(path.join(dir, 'ssh.log')).pipe(Effect.orElseSucceed(() => ''))

    return { run, start, sshLog, remoteFile: path.join(dir, 'land-git.sh') }
  })

/** One lander on this machine: the stub ssh runs its command here, so the copy, the compare and the rename are real. */
const lander = (input: { readonly file?: string; readonly text: string; readonly half?: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-deploy-host-' })
    const [bin, home, lock] = [path.join(dir, 'bin'), path.join(dir, 'home'), path.join(dir, 'land-git.lock')]
    for (const folder of [bin, home, lock]) yield* fs.makeDirectory(folder)
    const file = path.join(home, input.file ?? 'land-git.sh')
    yield* fs.writeFileString(file, input.text)
    yield* fs.writeFileString(path.join(dir, 'main.sh'), 'echo main\n')
    yield* fs.writeFileString(path.join(bin, 'jj'), `#!/usr/bin/env bash\ncat '${path.join(dir, 'main.sh')}'\n`)
    // `half`: the connection ends after 4 bytes of the file and still answers 0.
    const copy = input.half === true ? 'case "$cmd" in "cat > "*) head -c 4 | bash -c "$cmd"; exit 0 ;; esac' : ''
    yield* fs.writeFileString(
      path.join(bin, 'ssh'),
      ['#!/usr/bin/env bash', 'host=${@: -2:1}; cmd=${@: -1}', '[ "$host" = down ] && exit 255', copy, 'exec bash -c "$cmd"'].join('\n'),
    )
    for (const program of ['jj', 'ssh']) yield* fs.chmod(path.join(bin, program), 0o755)
    const deploy = (hosts = `a,dest=${file}`) =>
      runCoded(Effect.scoped(program), {
        args: [],
        cwd: dir,
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          LANDER_DEPLOY_REPO: dir,
          LANDER_DEPLOY_FLEET: dir,
          LANDER_DEPLOY_HOSTS: hosts,
          LANDER_DEPLOY_LOCK: lock,
          LANDQ_CONFIG: '',
        },
      })
    const files = Effect.map(fs.readDirectory(home), names => names.toSorted())

    return { fs, path, home, file, lock, deploy, files, text: fs.readFileString(file) }
  })

describe('deploy-lander rules', () => {
  // The planted fault: any file a spec names is copied, so a helper lands beside land-git.sh and wins over the checkout's.
  it('leaves out a host whose file is not one the hosts run from a copy', () => {
    const conf = 'host own,cmd=bash /p/our-land.sh\nhost git,cmd=bash /p/land-git.sh\n'
    assert.deepStrictEqual(
      DeployLanderRules.hosts({ specs: '', conf }).map(host => host.name),
      ['git'],
    )
    assert.deepStrictEqual(DeployLanderRules.hosts({ specs: 'a,dest=/p/orphan-sweep.ts b,dest=/p/verdict-notes.ts c,dest=/p/land-git.sh.old', conf: '' }), [])
  })

  it('reads hosts from the environment, else landq.conf minus never=', () => {
    assert.deepStrictEqual(
      DeployLanderRules.hosts({
        specs: ' a,ssh=x,dest=/d/land-git.sh b,dest=/e/land-git.sh local,dest=/f/land-git.sh a,dest=/g/land-git.sh',
        conf: 'host z,cmd=bash /z',
      }),
      [
        { name: 'a', ssh: 'a', dest: '/g/land-git.sh', script: 'land-git.sh' },
        { name: 'b', ssh: 'b', dest: '/e/land-git.sh', script: 'land-git.sh' },
      ],
    )
    const conf = 'never=c\\ d\nhost a,ssh=s,config=/x,cmd=bash /a/land-git.sh --flag\nhost c,cmd=bash /c/land-git.sh\nhost e\n'
    assert.deepStrictEqual(DeployLanderRules.hosts({ specs: '', conf }), [{ name: 'a', ssh: 's', dest: '/a/land-git.sh', script: 'land-git.sh' }])
  })

  // The planted fault: land-git.sh compared with, and written over, whatever script a host's cmd= names.
  it("gives a host the script its cmd= runs, and never touches a host's own script", () => {
    const conf = 'host web,cmd=bash /p/land-project.sh\nhost own,cmd=bash /p/our-land.sh --fast\nhost git,cmd=bash -x /p/land-git.sh\n'
    assert.deepStrictEqual(DeployLanderRules.hosts({ specs: '', conf }), [
      { name: 'web', ssh: 'web', dest: '/p/land-project.sh', script: 'land-project.sh' },
      { name: 'git', ssh: 'git', dest: '/p/land-git.sh', script: 'land-git.sh' },
    ])
  })

  it('reads the landers a batch runs on and the drift exit code', () => {
    const status = 'lane 1: m (2s) 3:l-x\n 3  2026-12-20 l-x  running  batch of 1 on m (lane 1) mode=selected\n 4  2026-12-20 l-y  queued  by=me\n'
    assert.deepStrictEqual(DeployLanderRules.running(status), ['m'])
    assert.strictEqual(DeployLanderRules.driftCode({ matched: 1, answered: 2 }), 0)
    assert.strictEqual(DeployLanderRules.driftCode({ matched: 0, answered: 2 }), 3)
    assert.strictEqual(DeployLanderRules.driftCode({ matched: 0, answered: 0 }), 4)
  })
})

describe('deploy-lander on a host', () => {
  it.effect("replaces a changed file, keeps the old one beside it, and does not copy main's file again", () =>
    live(
      Effect.gen(function* () {
        const t = yield* lander({ text: 'echo old\n' })
        const first = yield* t.deploy()
        assert.strictEqual(first.code, 0, first.stdout)
        assert.strictEqual(yield* t.text, 'echo main\n')
        const files = yield* t.files
        assert.strictEqual(files.length, 2)
        assert.match(files[1] ?? '', /^land-git\.sh\.bak-\d{8}-\d{6}$/u)
        assert.strictEqual(yield* t.fs.readFileString(t.path.join(t.home, files[1] ?? '')), 'echo old\n')

        // A second backup would show a second copy: remove the first, so one made in the same second counts too.
        yield* t.fs.remove(t.path.join(t.home, files[1] ?? ''))
        const again = yield* t.deploy()
        assert.strictEqual(again.code, 0, again.stdout)
        assert.match(again.stdout, /a: [0-9a-f]{64} OK \(already current\)/u)
        assert.deepStrictEqual(yield* t.files, ['land-git.sh'])
      }),
    ),
  )

  // The planted fault: comparing only after the rename leaves four bytes of a script as the host's land command.
  it.effect('leaves the old file whole when the copy breaks off half way, and names the host', () =>
    live(
      Effect.gen(function* () {
        const t = yield* lander({ text: 'echo old\n', half: true })
        const result = yield* t.deploy()
        assert.strictEqual(result.code, 1)
        assert.match(result.stdout, /fail a: .* did not arrive whole; .*land-git\.sh is unchanged/u)
        assert.strictEqual(yield* t.text, 'echo old\n')
        assert.deepStrictEqual(yield* t.files, ['land-git.sh'])
      }),
    ),
  )

  it.effect('leaves a host alone while its gate runs, and names a host that does not answer', () =>
    live(
      Effect.gen(function* () {
        const t = yield* lander({ text: 'echo old\n' })
        yield* t.fs.writeFileString(t.path.join(t.lock, 'pid'), String(process.pid))
        const result = yield* t.deploy(`a,dest=${t.file} down,dest=${t.file}`)
        assert.match(result.stdout, /skip a: its gate is running/u)
        assert.match(result.stdout, /skip down: unreachable/u)
        assert.strictEqual(yield* t.text, 'echo old\n')
        assert.deepStrictEqual(yield* t.files, ['land-git.sh'])
      }),
    ),
  )

  it.effect('never writes a file outside the list', () =>
    live(
      Effect.gen(function* () {
        const t = yield* lander({ file: 'orphan-sweep.ts', text: 'old\n' })
        assert.strictEqual((yield* t.deploy()).code, 0)
        assert.strictEqual(yield* t.text, 'old\n')
        assert.deepStrictEqual(yield* t.files, ['orphan-sweep.ts'])
      }),
    ),
  )
})

describe('deploy-lander', () => {
  it.effect('--drift names the matching, the stale and the unreachable lander', () =>
    live(
      Effect.gen(function* () {
        const f = yield* fixture({ source: 'true\n', remote: 'true\n' })
        const result = yield* f.run(['--drift'], 'ok,dest=/l/land-git.sh down,dest=/l/land-git.sh')
        assert.strictEqual(result.code, 0, result.stderr)
        assert.match(result.stdout, /^main [0-9a-f]{64} land-git\.sh\nok ok\nskip down: unreachable\n$/u)

        const stale = yield* fixture({ source: 'true\n', remote: 'false\n' })
        const answer = yield* stale.start(['--drift'], 'old,dest=/l/land-git.sh')
        assert.strictEqual(answer.code, 3)
        assert.match(answer.stdout, /skip old: land-git\.sh [0-9a-f]{12} != main [0-9a-f]{12}/u)
      }),
    ),
  )

  // The planted fault: `ssh=local` handed to ssh as a host name.
  it.effect('--drift reads a lander with ssh=local on this host, without ssh', () =>
    live(
      Effect.gen(function* () {
        const f = yield* fixture({ source: 'true\n', remote: 'true\n' })
        const result = yield* f.run(['--drift'], `here,ssh=local,dest=${f.remoteFile}`)
        assert.strictEqual(result.code, 0, result.stderr)
        assert.match(result.stdout, /\nok here\n$/u)
        assert.strictEqual(yield* f.sshLog, '')
      }),
    ),
  )

  // The planted faults: land-git.sh (here `false`) written over another project's land command; a copy made of a file that is current.
  it.effect('installs land-project.sh where the host runs it, keeps the old copy, and leaves a current host alone', () =>
    live(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const f = yield* fixture({ source: 'false\n', remote: 'true\n' })
        const bin = path.join(path.dirname(f.remoteFile), 'lander')
        yield* fs.makeDirectory(bin)
        yield* fs.writeFileString(path.join(bin, 'land-project.sh'), 'old\n')
        const host = `here,ssh=local,dest=${path.join(bin, 'land-project.sh')}`
        const stale = yield* f.run(['--drift'], host)
        assert.strictEqual(stale.code, 3, stale.stderr)
        assert.match(stale.stdout, /^main [0-9a-f]{64} land-project\.sh\nskip here: land-project\.sh [0-9a-f]{12} != main [0-9a-f]{12}\n$/u)

        const first = yield* f.run([], host)
        assert.strictEqual(first.code, 0, first.stderr)
        const versioned = yield* fs.readFileString(new URL('../land-project.sh', import.meta.url).pathname)
        assert.strictEqual(yield* fs.readFileString(path.join(bin, 'land-project.sh')), versioned)
        const kept = (yield* fs.readDirectory(bin)).toSorted()
        assert.strictEqual(kept.length, 2)
        assert.match(kept[1] ?? '', /^land-project\.sh\.bak-/u)
        assert.strictEqual(yield* fs.readFileString(path.join(bin, kept[1] ?? '')), 'old\n')

        const again = yield* f.run([], host)
        assert.match(again.stdout, /here: [0-9a-f]{64} OK \(already current\)/u)
        assert.deepStrictEqual((yield* fs.readDirectory(bin)).toSorted(), kept)
        assert.strictEqual(yield* f.sshLog, '')
      }),
    ),
  )

  it.effect('--dry-run plans every host and never opens ssh; a source failing bash -n refuses first', () =>
    live(
      Effect.gen(function* () {
        const f = yield* fixture({ source: 'true\n', remote: 'true\n' })
        const plan = yield* f.run(['--dry-run'], 'a,dest=/a/land-git.sh')
        assert.strictEqual(plan.code, 0, plan.stderr)
        assert.match(plan.stdout, /a: would copy to \/a\/land-git\.sh/u)
        assert.strictEqual(yield* f.sshLog, '')

        const broken = yield* fixture({ source: 'if then fi (\n', remote: 'true\n' })
        const refused = yield* broken.run([], 'a,dest=/a/land-git.sh')
        assert.strictEqual(refused.code, 2)
        assert.match(refused.stderr, /bash -n/u)
        assert.strictEqual(yield* broken.sshLog, '')
      }),
    ),
  )

  it.effect('refuses an unknown flag and --drift mixed with a deploy flag', () =>
    live(
      Effect.gen(function* () {
        const f = yield* fixture({ source: 'true\n', remote: 'true\n' })
        assert.strictEqual((yield* f.run(['--drift', '--dry-run'], '')).code, 64)
        assert.strictEqual((yield* f.run(['--what'], '')).code, 64)
      }),
    ),
  )
})
