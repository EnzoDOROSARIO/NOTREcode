import { assert, describe, it } from '@effect/vitest'
import { dockerComputePlugin } from '../src/index.ts'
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

describe('compute-docker on real processes', () => {
  it.live(
    'compute-docker: a fake docker CLI gets `--env NOTRECODE_ENROLLMENT_TOKEN` with the value only in its environment',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const argvLog = path.join(dir.root, 'docker-argv.log')
          const pidFile = path.join(dir.root, 'container.pid')
          // `run`: logs argv and whether the token is in the environment, then starts what follows the image here.
          // `rm`: stops that process. The image is `fake-image`.
          const fakeDocker = yield* script(
            dir,
            'docker',
            [
              `printf '%s\\n' "$*" >> '${argvLog}'`,
              `if [ "$1" = rm ]; then if [ -f '${pidFile}' ]; then read -r pid < '${pidFile}'; kill "$pid" 2>/dev/null; fi; exit 0; fi`,
              `if [ -n "$NOTRECODE_ENROLLMENT_TOKEN" ]; then printf 'token-env=set\\n' >> '${argvLog}'; fi`,
              'while [ "$#" -gt 0 ] && [ "$1" != fake-image ]; do shift; done',
              'shift',
              // Job control gives the worker its own process group, as a container is not a child of the docker CLI.
              'set -m',
              `"$@" </dev/null >/dev/null 2>&1 &`,
              `printf '%s\\n' "$!" > '${pidFile}'`,
            ].join('\n'),
          )
          const tokens = yield* Ref.make<ReadonlyArray<string>>([])
          const kernel = yield* boot({
            dir,
            coordinator: yield* coordinator,
            extra: [tokenTap(tokens)],
            adapters: [
              dockerComputePlugin({
                dockerPath: fakeDocker,
                image: 'fake-image',
                hostAlias: null,
                command: [process.execPath, yield* workerMain, '--url', '{url}'],
                workerHome: path.join(dir.homes, 'docker-1'),
              }),
            ],
          })
          yield* lifecycle(kernel, 'docker', dir.workspace)
          const argv = yield* fs.readFileString(argvLog)
          assert.include(argv, '--env NOTRECODE_ENROLLMENT_TOKEN')
          assert.include(argv, 'token-env=set')
          assert.include(argv, 'rm --force notrecode-compute-docker-1')
          assert.notInclude(argv, (yield* Ref.get(tokens))[0] ?? 'missing')
        }),
      ),
    // 15 s: the fake docker starts one Node worker process.
    15_000,
  )
})
