import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { codeRun, type CodeRunOutput } from '../src/contracts.ts'
import { kernelLayer, makeLedger } from './harness.ts'

/**
 * `plugins/codemode/README.md` ("Threat model" 1, `CodemodeSettings.wrapper`) says a program can run under an OS
 * sandbox command prefix (`sandbox-exec` on macOS, `unshare -rn` on Linux), and no test exercised it. This proves the
 * prefix is applied to the real `node --permission` command line and that a wrapper that cannot start fails with the
 * recovery hint. Whether a given OS sandbox *blocks the network* is the periodic `codemode/network-isolation` check:
 * it needs `sandbox-exec` and a listening socket, which a unit test should not own.
 */

/** Each program is a fresh `node --permission` process (~150 ms), plus whatever the wrapper adds. */
const processTimeout = 20_000

describe('codemode.run sandbox wrapper', () => {
  it.live(
    'a wrapper prefix is applied to the sandbox command line, and a missing wrapper fails with a recovery hint',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-codemode-wrapper-' })
        const recorded = path.join(root, 'argv.txt')
        const wrapper = path.join(root, 'wrapper.sh')
        // Records the command line it is handed, then runs it: what an OS sandbox wrapper has to do.
        yield* fs.writeFileString(wrapper, `#!/bin/sh\nprintf '%s\\n' "$@" > ${recorded}\nexec "$@"\n`)
        yield* fs.chmod(wrapper, 0o755)

        const ledger = yield* makeLedger
        const output = yield* Effect.flatMap(Effect.service(Kernel), kernel =>
          kernel.invoke(codeRun, { code: 'return { sum: (await api.math.add({ a: 2, b: 3 })).sum }' }),
        ).pipe(Effect.provide(kernelLayer({ ledger, settings: { wrapper: [wrapper] } })))
        const value = output satisfies CodeRunOutput
        assert.isTrue(value.ok, `program failed: ${JSON.stringify(value.error)}`)
        assert.deepStrictEqual(value.value, { sum: 5 }, 'the wrapped program runs and calls operations')

        const argv = (yield* fs.readFileString(recorded)).split('\n').filter(line => line !== '')
        assert.include(argv, '--permission', `the wrapper received ${argv.join(' ')}`)
        assert.include(argv, '--disallow-code-generation-from-strings')
        assert.match(argv.join(' '), /sandbox-runner\.(?:ts|mjs)/u, 'the runner is the program the wrapper launches')

        const broken = yield* Effect.result(
          Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(codeRun, { code: 'return 1' })).pipe(
            Effect.provide(kernelLayer({ ledger, settings: { wrapper: [path.join(root, 'missing-sandbox')] } })),
          ),
        )
        assert.strictEqual(broken._tag, 'Failure')
        const failure = broken._tag === 'Failure' ? broken.failure : undefined
        assert.include(JSON.stringify(failure), 'missing-sandbox')
        assert.include(JSON.stringify(failure), 'remove `wrapper`', 'the failure says how to recover')
      }).pipe(Effect.provide(NodeServices.layer)),
    processTimeout,
  )
})
