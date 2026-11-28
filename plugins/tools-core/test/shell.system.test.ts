import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, withInvocation } from '@maocode/kernel'
import { notifyPublish, PublishReceipt } from '@maocode/runtime-contracts/notifications'
import { Effect, Queue } from 'effect'
import { fsWrite, shellKill, shellOutput, shellRun } from '../src/contracts.ts'
import { shellOscDedupeKey, shellOscKind } from '../src/notification.ts'
import { agentIn, workspace } from './harness.ts'

/**
 * These spawn real shells: the claims are about processes, pipes, signals and environments. Starting /bin/sh costs
 * 250–500 ms on a macOS machine with endpoint security (seconds when the machine is loaded), the tests run concurrently,
 * and each sizes its timeout to its spawns. The deadline only bounds a hung run.
 * Run absolute system binaries or builtins, never a PATH command: executing a Nix-store binary stalls for seconds to
 * tens of seconds under memory pressure (measured 1–24 s here), which outlives any deadline.
 */
const spawns = (count: number) => 10_000 + count * 2_000
describe.concurrent('shell.run', () => {
  it.live(
    'runs in the workspace (or a cwd inside it) and returns the exit code, stdout and stderr',
    () =>
      Effect.gen(function* () {
        const { kernel, fs, path, root } = yield* workspace()
        yield* kernel.invoke(fsWrite, { path: 'sub/marker.txt', content: 'm' })
        const sub = yield* fs.realPath(path.join(root, 'sub'))
        // One shell proves the cwd, the exit code and both streams; a second spawn would only re-prove the same wiring.
        const result = yield* kernel.invoke(shellRun, { command: '/bin/ls; pwd -P; echo oops >&2; exit 3', cwd: 'sub' })
        assert.deepStrictEqual(result, {
          _tag: 'Completed',
          status: 'exited',
          exitCode: 3,
          stdout: `marker.txt\n${sub}\n`,
          stderr: 'oops\n',
          stdoutDropped: 0,
          stderrDropped: 0,
        })
        assert.strictEqual((yield* Effect.flip(kernel.invoke(shellRun, { command: 'true', cwd: '..' })))._tag, 'PathOutsideWorkspace')
        assert.isFalse(yield* fs.exists(path.join(root, '..', 'never')))
      }),
    spawns(1),
  )

  it.live(
    'strips secrets from the environment and keeps the rest',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace({
          tools: {
            shell: {
              environment: { PATH: '/usr/bin:/bin', GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'y', DB_PASSWORD: 'z', SSH_AUTH_SOCK: '/tmp/agent', EDITOR: 'vi' },
            },
          },
        })
        const result = yield* kernel.invoke(shellRun, { command: 'env | sort' })
        assert.isTrue(result._tag === 'Completed')
        if (result._tag !== 'Completed') return
        const names = result.stdout
          .split('\n')
          .map(line => line.split('=')[0])
          .filter(name => name !== '' && name !== 'PWD' && name !== 'SHLVL' && name !== '_')
        assert.deepStrictEqual(names, ['EDITOR', 'PATH', 'SSH_AUTH_SOCK'])
      }),
    spawns(1),
  )

  it.live(
    'keeps the tail of long output and counts what it dropped',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace({ tools: { limits: { shellOutputBytes: 10 } } })
        const result = yield* kernel.invoke(shellRun, { command: 'for i in 1 2 3 4 5 6 7 8 9; do echo line$i; done' })
        assert.deepInclude(result, { _tag: 'Completed', stdout: 'ne8\nline9\n', stdoutDropped: 54 - 10 })
      }),
    spawns(1),
  )

  it.live(
    'kills a command past its timeout, with its whole process group',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace()
        // A grandchild records its pid and outlives the timeout; killing the group must take it down too. The deadline is
        // the command's own run, after the shell booted, so it stays short.
        // Absolute binaries and builtins: exec through a Nix-store PATH can stall for seconds under memory pressure.
        const result = yield* kernel.invoke(shellRun, { command: '/bin/sleep 30 & echo $! > sleep.pid; echo started; wait', timeoutMs: 2_500 })
        assert.deepInclude(result, { _tag: 'Completed', status: 'timedOut', exitCode: null, stdout: 'started\n' })
        const alive = yield* kernel.invoke(shellRun, { command: 'read -r pid < sleep.pid; kill -0 "$pid" 2>/dev/null && echo alive || echo gone' })
        assert.deepInclude(alive, { stdout: 'gone\n' })
      }),
    spawns(2) + 2_000,
  )
})

describe.concurrent('background jobs', () => {
  it.live(
    'a background job returns an id at once; shell.output waits for its end and returns its output',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace()
        const started = yield* kernel.invoke(shellRun, { command: 'echo hello; echo bye >&2', background: true }).pipe(withInvocation(agentIn('t1')))
        assert.strictEqual(started._tag, 'Started')
        if (started._tag !== 'Started') return
        const done = yield* kernel.invoke(shellOutput, { jobId: started.jobId, wait: true })
        assert.deepInclude(done, { jobId: started.jobId, status: 'exited', exitCode: 0, stdout: 'hello\n', stderr: 'bye\n' })
        const badCwd = yield* Effect.flip(kernel.invoke(shellRun, { command: 'true', cwd: 'missing-dir', background: true }))
        assert.isTrue(badCwd._tag === 'ShellFailure' && badCwd.hint.includes('cwd'))
      }),
    spawns(2),
  )

  it.live(
    'shell.kill stops a running job and its children; an unknown job says how to start one',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace()
        const started = yield* kernel.invoke(shellRun, { command: 'echo up; /bin/sleep 30', background: true })
        if (started._tag !== 'Started') return assert.fail('expected a job id')
        const running = yield* kernel.invoke(shellOutput, { jobId: started.jobId })
        assert.strictEqual(running.status, 'running')
        const killed = yield* kernel.invoke(shellKill, { jobId: started.jobId })
        assert.deepInclude(killed, { status: 'killed', exitCode: null })
        assert.strictEqual((yield* kernel.invoke(shellKill, { jobId: started.jobId })).status, 'killed', 'killing again is a no-op')
        const missing = yield* Effect.flip(kernel.invoke(shellOutput, { jobId: 'job-404' }))
        assert.isTrue(missing._tag === 'JobNotFound' && missing.hint.includes('background: true'))
      }),
    spawns(1),
  )

  it.live(
    'strips terminal notification escapes from the output and publishes each as one neutral event, sourced to the command and the thread',
    () =>
      Effect.gen(function* () {
        const recorded = yield* Queue.unbounded<typeof notifyPublish.input.Type>()
        // The neutral contract, implemented by a capture so the test needs no center and no database.
        const center = definePlugin({
          id: 'capture-center',
          version: '1.0.0',
          operations: [notifyPublish],
          setup: Effect.succeed([
            contribute(notifyPublish).impl({
              name: 'capture',
              run: input => Effect.as(Queue.offer(recorded, input), PublishReceipt.make({ _tag: 'Accepted' })),
            }),
          ]),
        })
        const { kernel } = yield* workspace({ plugins: [center] })
        const command = "printf 'a\\033]9;tests passed\\007b\\n'; printf '\\033]777;notify;Build;done\\033\\\\' >&2"
        const result = yield* kernel.invoke(shellRun, { command }).pipe(withInvocation(agentIn('thread-9')))
        assert.deepInclude(result, { stdout: 'ab\n', stderr: '', exitCode: 0 })
        const events = [yield* Queue.take(recorded), yield* Queue.take(recorded)].sort((left, right) => left.body.localeCompare(right.body))
        // Which stream drained first decides which escape got index 0, so the index is checked by the key, not per row.
        assert.deepStrictEqual(
          events.map(event => ({
            producer: event.producer,
            kind: event.kind,
            severity: event.severity,
            audience: event.audience,
            subject: event.subject,
            title: event.title,
            body: event.body,
          })),
          [
            {
              producer: 'tools-core',
              kind: shellOscKind.id,
              severity: 'info',
              audience: { _tag: 'Participant', participant: 'alice' },
              subject: { kind: 'shell', id: command, thread: 'thread-9' },
              title: 'Build',
              body: 'done',
            },
            {
              producer: 'tools-core',
              kind: shellOscKind.id,
              severity: 'info',
              audience: { _tag: 'Participant', participant: 'alice' },
              subject: { kind: 'shell', id: command, thread: 'thread-9' },
              title: `shell ${command}`,
              body: 'tests passed',
            },
          ],
        )
        // One escape of one run is one notice: the key names the command and which escape it was.
        assert.deepStrictEqual(
          [...new Set(events.map(event => event.dedupeKey))].sort(),
          [shellOscDedupeKey({ command, index: 0 }), shellOscDedupeKey({ command, index: 1 })].sort(),
        )
      }),
    spawns(1),
  )
})
