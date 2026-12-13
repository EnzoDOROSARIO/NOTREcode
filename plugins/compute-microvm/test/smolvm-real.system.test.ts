import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Shell } from '@notrecode/compute/shell'
import { Config, Duration, Effect, FileSystem, Path, Redacted } from 'effect'
import { MicrovmScripts } from '../src/index.ts'

/**
 * The smolvm engine's scripts against a real smolvm (libkrun microVMs; on this Mac through Hypervisor.framework): create
 * a branchable machine, start a stand-in worker that proves the token arrived through `--secret-env`, fork it, check
 * the copy kept the prepared state but not the worker, destroy both. Runs when the smolvm binary exists
 * (`NOTRECODE_SMOLVM_PATH`, default the lab install under /tmp/boat-lab); its state lives in a temporary
 * `SMOLVM_STATE_DIR`, so nothing outside it is touched.
 */
const settings = Config.all({
  smolvm: Config.String('NOTRECODE_SMOLVM_PATH').pipe(Config.withDefault('/tmp/boat-lab/smolvm/smolvm-1.37.4-darwin-arm64/smolvm')),
  image: Config.String('NOTRECODE_SMOLVM_IMAGE').pipe(Config.withDefault('alpine')),
})

describe('smolvm engine on a real smolvm', () => {
  it.live(
    'creates a branchable microVM, hands the token over through --secret-env, forks it cold, from the warm pool and as a batch, destroys all',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        if (!(yield* fs.exists(env.smolvm))) {
          yield* Effect.logInfo(`smolvm-real skipped: no smolvm at ${env.smolvm} (set NOTRECODE_SMOLVM_PATH)`)
          return
        }
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-smolvm-' })
        const stateDir = path.join(dir, 'state')
        yield* fs.makeDirectory(stateDir)
        const sh = (script: string, what: string, stdin?: Redacted.Redacted<string>) =>
          Shell.run({
            command: '/bin/sh',
            args: ['-c', script],
            stdin,
            env: { SMOLVM_STATE_DIR: stateDir },
            timeoutMs: 240_000,
            what,
            hint: 'see the smolvm output',
          }).pipe(Effect.flatMap(outcome => Shell.requireSuccess(outcome, what, 'see the smolvm output')))
        const guest = (name: string, command: string) =>
          sh(`${Shell.quote(env.smolvm)} machine exec --name ${Shell.quote(name)} -- /bin/sh -c ${Shell.quote(command)}`, `exec in ${name}`)
        const smolvm = Shell.quote(env.smolvm)
        // Whatever the test left behind in its own state directory: branches first (`--cascade`), then the rest.
        yield* Effect.addFinalizer(() =>
          Effect.ignore(
            sh(
              `for pass in 1 2; do ${smolvm} machine ls | /usr/bin/awk 'NR > 2 { print $1 }' | while read -r name; do ${smolvm} machine delete --name "$name" --force --cascade >/dev/null 2>&1; done; done`,
              'delete leftovers',
            ),
          ),
        )

        const created = yield* sh(
          MicrovmScripts.createSmolvm({
            homeRoot: dir,
            machineId: 'real-1',
            smolvm: env.smolvm,
            name: 'notrecode-real-1',
            image: env.image,
            cpu: 1,
            memoryMb: 512,
            extra: [],
          }),
          'create',
        )
        assert.include(created.stdout, `home=`)
        const kernel = (yield* guest('notrecode-real-1', 'uname -sr; echo tools-installed > /root/prepared')).stdout.trim()
        assert.match(kernel, /^Linux \d+\.\d+/)

        const token = Redacted.make('0123456789abcdef0123456789abcdef')
        // A stand-in for `notre worker join`: it records whether the token reached its environment, then idles.
        const standIn = [
          '/bin/sh',
          '-c',
          'if [ "$NOTRECODE_ENROLLMENT_TOKEN" = 0123456789abcdef0123456789abcdef ]; then echo token-ok > /root/token-check; fi; exec sleep 600',
        ]
        yield* sh(MicrovmScripts.startSmolvm({ smolvm: env.smolvm, name: 'notrecode-real-1', command: standIn }), 'start', token)
        // The detached stand-in writes its file right away; exec returns before it ran, so wait on the file in the guest.
        assert.strictEqual(
          (yield* guest(
            'notrecode-real-1',
            'i=0; while [ ! -f /root/token-check ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done; cat /root/token-check; cat /tmp/notrecode-worker.pid >/dev/null && echo pid-ok',
          )).stdout.trim(),
          'token-ok\npid-ok',
        )

        const forked = (machineId: string) =>
          Effect.map(
            sh(
              MicrovmScripts.forkSmolvm({ homeRoot: dir, machineId, smolvm: env.smolvm, parent: 'notrecode-real-1', name: `notrecode-${machineId}` }),
              `fork ${machineId}`,
            ),
            outcome => /^vm=(\S+)$/mu.exec(outcome.stdout)?.[1] ?? '',
          )
        // What the provider runs in the background once a fork returned.
        const refill = sh(MicrovmScripts.refillSmolvmPool({ homeRoot: dir, smolvm: env.smolvm, parent: 'notrecode-real-1', poolSize: 1 }), 'refill')
        const inherited = (name: string) =>
          Effect.map(guest(name, 'cat /root/prepared; if [ -f /tmp/notrecode-worker.pid ]; then echo worker-kept; else echo worker-stopped; fi'), outcome =>
            outcome.stdout.trim(),
          )
        // Cold: no held slot yet, so it branches; the refill then fills the pool with one held slot.
        const [coldTime, cold] = yield* Effect.timed(forked('real-1-f1'))
        const coldMs = Duration.toMillis(coldTime)
        assert.strictEqual(cold, 'notrecode-real-1-f1')
        assert.strictEqual(yield* inherited(cold), 'tools-installed\nworker-stopped')
        const [refillTime, refilled] = yield* Effect.timed(refill)
        assert.include(refilled.stdout, 'held=1')
        const refillMs = Duration.toMillis(refillTime)
        const held = yield* fs.readDirectory(path.join(dir, 'pool', 'notrecode-real-1'))
        assert.strictEqual(held.length, 1)
        // Warm: handed the held slot, which carries the prepared state too; the refill is no longer part of it.
        const [warmTime, warm] = yield* Effect.timed(forked('real-1-f2'))
        const warmMs = Duration.toMillis(warmTime)
        yield* refill
        assert.strictEqual(warm, held[0])
        assert.strictEqual(yield* inherited(warm), 'tools-installed\nworker-stopped')
        // Batch: two copies in one `branch --count`.
        yield* sh(MicrovmScripts.forkBatchSmolvm({ smolvm: env.smolvm, parent: 'notrecode-real-1', prefix: 'notrecode-real-1-fb', count: 2 }), 'batch fork')
        // As compute.fork does: each copy's own fork step then finds its batch child (not a pool slot) and stops its worker.
        for (const machineId of ['real-1-fb-0', 'real-1-fb-1']) {
          const name = yield* forked(machineId)
          assert.strictEqual(name, `notrecode-${machineId}`)
          assert.strictEqual(yield* inherited(name), 'tools-installed\nworker-stopped')
        }
        yield* Effect.logInfo(
          `smolvm-real ${kernel}: created, token via --secret-env, cold fork, warm-pool fork ${warmMs} ms (cold fork ${coldMs} ms, refill of 1 slot ${refillMs} ms, now after the fork), batch of 2`,
        )

        for (const [name, machineId] of [
          ['notrecode-real-1-f1', 'real-1-f1'],
          [warm, 'real-1-f2'],
          ['notrecode-real-1-fb-0', 'real-1-fb-0'],
          ['notrecode-real-1-fb-1', 'real-1-fb-1'],
          ['notrecode-real-1', 'real-1'],
        ] as const)
          yield* sh(
            MicrovmScripts.destroySmolvm({ smolvm: env.smolvm, name, home: path.join(dir, machineId), pool: MicrovmScripts.poolDir(dir, name) }),
            `destroy ${name}`,
          )
        const listed = yield* sh(`${smolvm} machine ls`, 'list')
        assert.notInclude(listed.stdout, 'notrecode-')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // 600 s: a real microVM boot (an image pull on first use), four branches and a held refill on a heavily loaded Mac.
    600_000,
  )
})
