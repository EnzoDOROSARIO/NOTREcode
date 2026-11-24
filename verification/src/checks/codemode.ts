import { Host } from '@maocode/host'
import { Effect, FileSystem, Path } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/codemode/README.md` threat model 1 recommends `wrapper: ['sandbox-exec', '-p', '(version 1)(allow
 * default)(deny network*)']` on macOS, and no test proved an OS sandbox actually denies the network. The
 * `wrapper.system.test.ts` test proves the prefix is applied; this check proves the denial itself, by comparing one
 * loopback connection with and without the sandbox (closed port → `ECONNREFUSED` means the connect was allowed).
 */

const probe = `
try {
  await fetch('http://127.0.0.1:54329/')
  console.log('reached')
} catch (error) {
  console.log('code:', error.cause?.code ?? error.name)
}
`

export const networkIsolation: Check = {
  id: 'codemode/network-isolation',
  title: '`sandbox-exec` denying the network is what stops the sandboxed program',
  cost: 'machine',
  ledger: 'E1',
  requires: {
    platforms: ['darwin'],
    binaries: ['sandbox-exec'],
    note: 'the Linux equivalent (`unshare -rn`) is not probed yet',
  },
  run: () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* Commands.tempDirectory('maocode-verify-network-')
      const script = path.join(directory, 'probe.mjs')
      yield* Commands.asCheck(fs.writeFileString(script, probe), 'could not write the network probe')

      const unrrestricted = yield* Commands.run({ command: (yield* Host).execPath, args: [script], timeoutMs: 30_000 })
      yield* Checks.requireThat(
        unrrestricted.stdout.includes('code: ECONNREFUSED'),
        'the control run did not reach the connect: the probe is wrong, not the sandbox',
        Checks.quote(unrrestricted.stdout),
      )

      const denied = yield* Commands.run({
        command: 'sandbox-exec',
        args: ['-p', '(version 1)(allow default)(deny network*)', (yield* Host).execPath, script],
        timeoutMs: 30_000,
      })
      yield* Checks.requireThat(
        denied.stdout.includes('code: EPERM'),
        'the sandboxed probe did not get EPERM: network isolation is not in effect',
        Checks.quote(denied.stdout),
      )
      return Checks.passed(
        'the same loopback connect is ECONNREFUSED without the wrapper and EPERM under `(deny network*)`',
        [Checks.quote(unrrestricted.stdout, 2), Checks.quote(denied.stdout, 2)].join('\n'),
      )
    }),
}
