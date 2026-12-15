import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/codemode/README.md` threat model 1 recommends `wrapper: ['sandbox-exec', '-p', '(version 1)(allow
 * default)(deny network*)']` on macOS, and no test proved an OS sandbox actually denies the network. The
 * `wrapper.system.test.ts` test proves the prefix is applied; this check proves the denial itself, by comparing one
 * loopback connection with and without the sandbox (closed port → `ECONNREFUSED` means the connect was allowed).
 *
 * The Linux equivalent is a network namespace: `unshare -rn` leaves the new namespace with only a down `lo`, so the
 * same connect has no route (`ENETUNREACH`) where the control one is refused.
 */

const probe = `
try {
  await fetch('http://127.0.0.1:54329/')
  console.log('reached')
} catch (error) {
  console.log('code:', error.cause?.code ?? error.name)
}
`

/** The platforms whose sandbox this check knows how to prove, and the error the probe must then print. */
type Sandboxed = 'darwin' | 'linux'

/**
 * One probe's verdict, kept pure so a fixture stdout decides it in `verification/test/codemode-check.test.ts`: the
 * control run is `ECONNREFUSED` (the connect happened and the port is closed), and each sandbox must turn it into its
 * own denial — `EPERM` from macOS's seatbelt, `ENETUNREACH` (or `EPERM`) from a network namespace with no route.
 */
export class NetworkIsolation {
  /** The control run: no sandbox, so the connect happens and the closed port refuses it. */
  static readonly allowed = 'ECONNREFUSED'

  static readonly denied = {
    darwin: ['EPERM'],
    linux: ['ENETUNREACH', 'EPERM'],
  } satisfies Readonly<Record<Sandboxed, ReadonlyArray<string>>>

  /** The error code the probe printed, or nothing when it printed `reached` (no denial at all) or nothing usable. */
  static codeOf(stdout: string): string | undefined {
    return /code: (\w+)/u.exec(stdout)?.[1]
  }

  static verdict(input: { readonly platform: Sandboxed; readonly sandboxed: boolean; readonly stdout: string }) {
    const expected = input.sandboxed ? NetworkIsolation.denied[input.platform] : [NetworkIsolation.allowed]
    const code = NetworkIsolation.codeOf(input.stdout)
    const ok = code !== undefined && expected.includes(code)
    const line =
      code === undefined
        ? `the probe printed no error code, so the connect either worked or never ran: ${Checks.quote(input.stdout, 2)}`
        : `the probe got ${code} where ${expected.join(' or ')} was expected`
    return { ok, code, expected, line }
  }
}

export const networkIsolation: Check = {
  id: 'codemode/network-isolation',
  title: '`sandbox-exec` denying the network is what stops the sandboxed program',
  cost: 'machine',
  ledger: 'E1',
  requires: {
    platforms: ['darwin', 'linux'],
    note: 'macOS needs `sandbox-exec`, Linux needs `unshare` with user namespaces (probed below, and a skip names whichever is missing)',
  },
  run: context =>
    Effect.gen(function* () {
      // `requires.platforms` already skips the platforms without a sandbox; the guard is what narrows the type here.
      if (context.platform !== 'darwin' && context.platform !== 'linux')
        return Checks.skipped(`no OS network sandbox this check can prove on ${context.platform}`)
      const platform = context.platform
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const execPath = (yield* Host).execPath
      const binary = platform === 'linux' ? 'unshare' : 'sandbox-exec'
      const sandbox = yield* Commands.asCheck(
        Commands.findBinary({ name: binary, repoRoot: context.repoRoot, env: context.env }),
        'could not look for the sandbox binary',
      )
      if (sandbox === undefined) return Checks.skipped(`${binary} is not on PATH: this machine cannot prove that an OS sandbox denies the network`)
      const directory = yield* Commands.tempDirectory('notrecode-verify-network-')
      const script = path.join(directory, 'probe.mjs')
      yield* Commands.asCheck(fs.writeFileString(script, probe), 'could not write the network probe')

      const control = yield* Commands.run({ command: execPath, args: [script], timeoutMs: 30_000 })
      const reached = NetworkIsolation.verdict({ platform, sandboxed: false, stdout: control.stdout })
      yield* Checks.requireThat(
        reached.ok,
        `the control run did not reach the connect: the probe is wrong, not the sandbox (exit ${control.exitCode})`,
        [reached.line, Checks.quote(control.stdout, 2), Checks.quote(control.stderr, 2)].join('\n'),
      )

      const args = platform === 'linux' ? ['-rn', execPath, script] : ['-p', '(version 1)(allow default)(deny network*)', execPath, script]
      const denied = yield* Commands.run({ command: sandbox, args, timeoutMs: 30_000 })
      const isolated = NetworkIsolation.verdict({ platform, sandboxed: true, stdout: denied.stdout })
      yield* Checks.requireThat(
        isolated.ok,
        `the sandboxed probe did not report ${isolated.expected.join(' or ')}: network isolation is not in effect (exit ${denied.exitCode})`,
        [isolated.line, Checks.quote(denied.stdout, 2), Checks.quote(denied.stderr, 4)].join('\n'),
      )

      return Checks.passed(
        `the same loopback connect is ${NetworkIsolation.allowed} without the sandbox and ${isolated.code ?? isolated.expected.join(' or ')} under ${platform === 'linux' ? '`unshare -rn`' : '`(deny network*)`'}`,
        [Checks.quote(control.stdout, 2), Checks.quote(denied.stdout, 2)].join('\n'),
      )
    }),
}
