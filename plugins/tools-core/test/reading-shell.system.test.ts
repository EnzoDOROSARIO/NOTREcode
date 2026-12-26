import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type ShellRunResult, shellReadingProgram, shellRun } from '../src/contracts.ts'
import type { SandboxOptions } from '../src/sandbox-settings.ts'
import { agentIn, workspace } from './harness.ts'
import { heldThreads } from './held-threads.ts'

/** Real `sandbox-exec` or bubblewrap and real writes: the proof that a held thread's commands cannot change anything. */
const deadline = 60_000

const sandbox = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const { arch, platform } = globalThis.process
    const candidates =
      platform === 'darwin'
        ? ['/usr/bin/sandbox-exec']
        : platform === 'linux' && arch === 'x64'
          ? ['/usr/bin/bwrap', '/bin/bwrap', '/run/current-system/sw/bin/bwrap']
          : []
    for (const candidate of candidates) if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate

    return undefined
  }).pipe(Effect.provide(NodeServices.layer)),
)

const completed = (result: ShellRunResult) => (result._tag === 'Completed' ? result : assert.fail(`expected the command to end, got ${result._tag}`))

/** A Git repository with one file, and a directory beside it. */
const held = (tools: { readonly sandbox?: SandboxOptions } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const base = yield* fs.makeTempDirectoryScoped({ prefix: 'reading-shell-' }).pipe(Effect.flatMap(fs.realPath))
    const root = path.join(base, 'work')
    const outside = path.join(base, 'outside')
    yield* fs.makeDirectory(root)
    yield* fs.makeDirectory(outside)
    yield* fs.writeFileString(path.join(root, 'seed.txt'), 'seed\n')
    const bound = yield* workspace({ root, tools, approvals: { defaultMode: 'full-access' }, plugins: [heldThreads] })
    const run = (command: string, thread = 'held') =>
      Effect.map(bound.kernel.invoke(shellRun, { command }).pipe(withInvocation(agentIn(thread, root))), completed)
    yield* run('git init -q . && git add seed.txt && git -c user.name=t -c user.email=t@example.com commit -qm seed', 'free')

    return { fs, path, root, outside, run, kernel: bound.kernel }
  })

describe.skipIf(sandbox === undefined)('the shell of a thread that only reads', () => {
  it.live(
    'no command changes the workspace or the disk beside it, however it writes, and the refusal says why',
    () =>
      Effect.gen(function* () {
        const { fs, outside, path, root, run } = yield* held()
        const tries = [
          'echo a > a.txt',
          `echo a > ${outside}/a.txt`,
          'rm seed.txt',
          'mv seed.txt moved.txt',
          'chmod 777 seed.txt',
          'ln -s "$PWD" "$TMPDIR/link" && echo a > "$TMPDIR/link/b.txt"',
          `python3 -c 'open("c.txt", "w").write("a")'`,
          'sh -c "echo a > d.txt"',
          'git commit --allow-empty -qm x',
        ]
        const results = yield* Effect.forEach(tries, command => Effect.map(run(command), result => ({ command, ...result })), { concurrency: 3 })
        for (const result of results) assert.notStrictEqual(result.exitCode, 0, `${result.command} ran`)
        assert.include(results[0]?.stderr, 'only-reads: this thread only reads')
        assert.deepStrictEqual((yield* fs.readDirectory(root)).toSorted(), ['.git', 'seed.txt'])
        assert.strictEqual(yield* fs.readFileString(path.join(root, 'seed.txt')), 'seed\n')
        assert.deepStrictEqual(yield* fs.readDirectory(outside), [])
        // The same command in a thread that is not held writes: the refusals above are the hold's.
        assert.strictEqual((yield* run('echo a > a.txt', 'free')).exitCode, 0)
        assert.isTrue(yield* fs.exists(path.join(root, 'a.txt')))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    deadline,
  )

  it.live(
    'the writes and the network the sandbox setting grants are not for a held thread',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const granted = yield* fs.makeTempDirectoryScoped({ prefix: 'reading-granted-', directory: '/var/tmp' }).pipe(Effect.flatMap(fs.realPath))
        const { run } = yield* held({ sandbox: { mode: 'enforce', allowWrite: [granted], network: true } })
        assert.strictEqual((yield* run(`echo a > ${granted}/free.txt`, 'free')).exitCode, 0)
        assert.notStrictEqual((yield* run(`echo a > ${granted}/held.txt`)).exitCode, 0)
        assert.deepStrictEqual(yield* fs.readDirectory(granted), ['free.txt'])
        // A listener on this machine: an open network reaches it, a closed one does not, whatever error it gives.
        const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
        const port = server.address._tag === 'InetAddressV4' ? server.address.port : assert.fail('the listener has no port')
        const connect = `python3 -c 'import socket\ntry: socket.create_connection(("127.0.0.1", ${port}), 2); print("connected")\nexcept OSError as error: print("closed")'`
        const local = globalThis.process.platform === 'darwin' ? '/var/run/mDNSResponder' : '/run/none'
        const connectLocal = `python3 -c 'import socket\ntry: socket.socket(socket.AF_UNIX).connect("${local}")\nexcept OSError as error: print(type(error).__name__)'`
        assert.strictEqual((yield* run(connect, 'free')).stdout, 'connected\n')
        assert.strictEqual((yield* run(connect)).stdout, 'closed\n')
        assert.strictEqual((yield* run(connectLocal)).stdout, 'PermissionError\n')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    deadline,
  )

  it.live(
    'reading commands work, and the temporary folder keeps what one command leaves for the next',
    () =>
      Effect.gen(function* () {
        const { run } = yield* held()
        const reads = {
          'cat seed.txt': 'seed\n',
          'git log --format=%s': 'seed\n',
          'git status --short': '',
          'grep -c seed seed.txt | cat': '1\n',
          'find . -name seed.txt': './seed.txt\n',
          'cat <<X\nheredoc\nX': 'heredoc\n',
          'python3 -c "print(1)"': '1\n',
          'cat seed.txt > /dev/null && echo quiet': 'quiet\n',
          'exit 3': '',
        }
        for (const [command, stdout] of Object.entries(reads)) {
          const result = yield* run(command)
          assert.deepStrictEqual({ command, stdout: result.stdout, exitCode: result.exitCode }, { command, stdout, exitCode: command === 'exit 3' ? 3 : 0 })
          assert.notInclude(result.stderr, 'only-reads:')
        }
        assert.strictEqual((yield* run('sort seed.txt > "$TMPDIR/sorted" && echo kept')).stdout, 'kept\n')
        assert.strictEqual((yield* run('cat "$TMPDIR/sorted"')).stdout, 'seed\n')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    deadline,
  )

  it.live(
    'the shell an external CLI is given writes only its own temporary files, and the two files that CLI names',
    () =>
      Effect.gen(function* () {
        const { fs, kernel, outside, path, root } = yield* held()
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const shell = yield* Effect.filter(['/bin/bash', '/usr/bin/bash', '/run/current-system/sw/bin/bash'], fs.exists).pipe(
          Effect.map(found => found[0] ?? assert.fail('no bash on this machine')),
        )
        const { cliFolder, program } = yield* kernel.invoke(shellReadingProgram, { threadId: 'held', shell })
        assert.strictEqual(path.basename(program), 'bash')
        const config = path.join(outside, 'config')
        yield* fs.makeDirectory(path.join(config, 'shell-snapshots'), { recursive: true })
        const run = (script: string) =>
          Effect.scoped(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(program, ['-c', script], { cwd: root, env: { CLAUDE_CONFIG_DIR: config }, extendEnv: true, stdin: 'ignore' }),
              )
              const [stdout, exitCode] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.all)), child.exitCode], { concurrency: 'unbounded' })

              return { stdout, exitCode: Number(exitCode) }
            }),
          )
        const cwdFile = path.join(cliFolder, 'claude-ab12-cwd')
        const ended = (command: string, file: string) => `eval '${command}' && pwd -P >| ${file}`

        assert.deepStrictEqual(yield* run(ended('cat seed.txt && cd .git', cwdFile)), { stdout: 'seed\n', exitCode: 0 })
        assert.strictEqual(yield* fs.readFileString(cwdFile), `${root}/.git\n`)
        assert.deepStrictEqual(yield* run('echo a > "$TMPDIR/kept" && cat "$TMPDIR/kept"'), { stdout: 'a\n', exitCode: 0 })
        const snapshot = path.join(config, 'shell-snapshots', 'snapshot-bash-1-a.sh')
        const start = "\\builtin echo '--- claude-code-snapshot-started ---'"
        assert.strictEqual((yield* run(`${start}\nSNAPSHOT_FILE=${snapshot}\necho a >| "$SNAPSHOT_FILE"`)).exitCode, 0)
        assert.strictEqual(yield* fs.readFileString(snapshot), 'a\n')

        const tries = [
          'echo a > a.txt',
          `echo a > ${outside}/a.txt`,
          `echo a > ${cliFolder}/a.txt`,
          `echo a > ${program}`,
          ended('true', `${outside}/claude-ab12-cwd`),
          ended('true', `${cliFolder}/claude-../../x-cwd`),
          `${start}\nSNAPSHOT_FILE=${outside}/a.sh\necho a >| "$SNAPSHOT_FILE"`,
          `${start}\nSNAPSHOT_FILE=${config}/shell-snapshots/snapshot-../../a.sh\necho a >| "$SNAPSHOT_FILE"`,
        ]
        for (const script of tries) assert.notStrictEqual((yield* run(script)).exitCode, 0, `${script} ran`)
        assert.deepStrictEqual((yield* fs.readDirectory(root)).toSorted(), ['.git', 'seed.txt'])
        assert.deepStrictEqual(yield* fs.readDirectory(outside), ['config'])
        assert.deepStrictEqual(yield* fs.readDirectory(config), ['shell-snapshots'])
        assert.deepStrictEqual(yield* fs.readDirectory(cliFolder), ['claude-ab12-cwd'])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    deadline,
  )
})
