import { assert, describe, it } from '@effect/vitest'
import { sshComputePlugin } from '../src/index.ts'
import { fleetEnroll, fleetRun, fleetWorkers } from '@notrecode/fleet'
import { contribute } from '@notrecode/kernel/contribution'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { computeProvision, computeRelease } from '@notrecode/compute/contracts'
import { boot, coordinator, platformLayer, scratch, type Scratch } from '@notrecode/compute/testing'
import { Effect, FileSystem, Path, Ref } from 'effect'

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

const readHello = 'IFS= read -r line < hello.txt; printf "%s\\n" "$line"'

/** Remembers each enrollment token, so a test can look for it where it must not be. */
const tokenTap = (tokens: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: 'token-tap',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(fleetEnroll).observe({
        name: 'tokens',
        tap: event => (event._tag === 'Succeeded' ? Ref.update(tokens, all => [...all, event.output.token]) : Effect.void),
      }),
    ]),
  })

const workerMain = Effect.flatMap(Path.Path, path => path.fromFileUrl(new URL(import.meta.resolve('@notrecode/fleet/worker-main'))))

const lifecycle = (kernel: KernelShape, provider: string, workspace: string) =>
  Effect.gen(function* () {
    const machine = yield* kernel.invoke(computeProvision, { provider, machineId: `${provider}-1`, spec: { labels: [provider] } })
    assert.deepStrictEqual([machine.state, machine.workerId], ['ready', `${provider}-1`])
    const ran = yield* kernel.invoke(fleetRun, { command: readHello, labels: [provider], workspace })
    assert.deepStrictEqual([ran.result.ranOn, ran.result.stdout], [`${provider}-1`, 'hello from the workspace\n'])
    const released = yield* kernel.invoke(computeRelease, { machineId: machine.id, confirm: true })
    assert.strictEqual(released.state, 'released')
    assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === machine.id))

    return machine
  })

/** Writes an executable shell script; it uses builtins and absolute paths only. */
const script = (dir: Scratch, name: string, body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(dir.root, name)
    yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`)
    yield* fs.chmod(file, 0o755)

    return file
  })

describe('compute-ssh on real processes', () => {
  it.live(
    'compute-ssh: a fake ssh runs the remote script here; the token travels on stdin and never on any command line',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const argvLog = path.join(dir.root, 'ssh-argv.log')
          // Logs its arguments, keeps the last one (the remote script) and runs it with this shell, stdin included. Job
          // control gives the worker its own process group, as a process on a remote host is not a child of ssh.
          const fakeSsh = yield* script(dir, 'ssh', `printf '%s\\n' "$*" >> '${argvLog}'\nwhile [ "$#" -gt 1 ]; do shift; done\nexec /bin/sh -c "set -m\n$1"`)
          const tokens = yield* Ref.make<ReadonlyArray<string>>([])
          const kernel = yield* boot({
            dir,
            coordinator: yield* coordinator,
            extra: [tokenTap(tokens)],
            adapters: [
              sshComputePlugin({
                sshPath: fakeSsh,
                hosts: [{ name: 'box', target: 'me@box', homeRoot: dir.homes, workerCommand: [process.execPath, yield* workerMain, '--url', '{url}'] }],
              }),
            ],
          })
          yield* lifecycle(kernel, 'ssh', dir.workspace)
          const argv = yield* fs.readFileString(argvLog)
          assert.include(argv, '-o BatchMode=yes')
          assert.include(argv, 'me@box')
          const token = (yield* Ref.get(tokens))[0] ?? 'missing'
          assert.notInclude(argv, token)
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'ssh-1')))
        }),
      ),
    // 15 s: the fake ssh starts one Node worker process.
    15_000,
  )
})
