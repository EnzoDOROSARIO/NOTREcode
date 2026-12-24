import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Schema } from 'effect'
import { shellRun } from '../src/contracts.ts'
import { resolveSandbox, SandboxOptions, sandboxCommand } from '../src/sandbox-settings.ts'
import { workspace } from './harness.ts'

const invocation = {
  bwrap: '/usr/bin/bwrap',
  root: '/ws',
  cwd: '/ws/sub',
  command: 'printf %s "hello world"',
  filter: '\\040\\000',
  network: false,
  allowWrite: [],
  caps: {},
  prlimit: undefined,
} as const

describe('sandbox settings', () => {
  it('defaults to off: no network, no extra writable path, no cap, no binary pinned', () => {
    assert.deepStrictEqual(resolveSandbox(undefined), {
      mode: 'off',
      network: false,
      allowWrite: [],
      caps: {},
      capped: false,
      bwrap: undefined,
    })
    assert.deepStrictEqual(resolveSandbox(Schema.decodeUnknownSync(SandboxOptions)({})), resolveSandbox(undefined))
  })

  it('turns megabytes into the byte limits the kernel takes', () => {
    const resolved = resolveSandbox(Schema.decodeUnknownSync(SandboxOptions)({ mode: 'enforce', memoryMb: 256, fileSizeMb: 2, openFiles: 64 }))
    assert.deepStrictEqual(resolved.caps, { memoryBytes: 268_435_456, fileSizeBytes: 2_097_152, openFiles: 64 })
    assert.isTrue(resolved.capped)
  })

  it('refuses a mode, a cap or a path it does not understand', () => {
    assert.throws(() => Schema.decodeUnknownSync(SandboxOptions)({ mode: 'enforced' }))
    assert.throws(() => Schema.decodeUnknownSync(SandboxOptions)({ memoryMb: 0 }))
    assert.throws(() => Schema.decodeUnknownSync(SandboxOptions)({ allowWrite: '/tmp' }))
  })

  it('passes a project file that sets one field and keeps the defaults for the rest', () => {
    const project = Schema.decodeUnknownSync(SandboxOptions)({ mode: 'enforce' })
    assert.deepStrictEqual(resolveSandbox(project), {
      mode: 'enforce',
      network: false,
      allowWrite: [],
      caps: {},
      capped: false,
      bwrap: undefined,
    })
  })
})

describe('sandbox command', () => {
  it('binds the disk read-only, the workspace read-write and denies the network', () => {
    assert.strictEqual(
      sandboxCommand(invocation),
      "{ printf '\\040\\000' | /usr/bin/bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --bind /ws /ws --chdir /ws/sub --unshare-pid --unshare-ipc --unshare-uts --unshare-net --die-with-parent --new-session --seccomp 9 -- /bin/sh -c 'printf %s \"hello world\"' 9<&0 0<&3 3<&-; } 3<&0",
    )
  })

  it('keeps the host network when it is granted, and caps only through prlimit', () => {
    const granted = sandboxCommand({ ...invocation, network: true, caps: { fileSizeBytes: 1_048_576 }, prlimit: '/usr/bin/prlimit' })
    assert.notInclude(granted, '--unshare-net')
    assert.isTrue(granted.endsWith('-- /usr/bin/prlimit --fsize=1048576 -- /bin/sh -c \'printf %s "hello world"\' 9<&0 0<&3 3<&-; } 3<&0'), granted)
    const uncapped = sandboxCommand(invocation)
    assert.notInclude(uncapped, 'prlimit')
  })

  it('binds each granted path at its own path', () => {
    const granted = sandboxCommand({ ...invocation, allowWrite: ['/home/me/cache', '/tmp/x'] })
    assert.include(granted, '--bind /ws /ws --bind /home/me/cache /home/me/cache --bind /tmp/x /tmp/x --chdir /ws/sub')
  })

  it('quotes one shell word per argument, so a quote in the command cannot break out', () => {
    const quoted = sandboxCommand({ ...invocation, command: "echo 'hi'" })
    assert.isTrue(quoted.endsWith("/bin/sh -c 'echo '\\''hi'\\''' 9<&0 0<&3 3<&-; } 3<&0"), quoted)
    const spaced = sandboxCommand({ ...invocation, root: '/ws with space', command: 'true' })
    assert.include(spaced, "--bind '/ws with space' '/ws with space'")
  })
})

/** The refusal's way out is a command a person copies: it must name a setting the registry knows (`tools.sandbox`). */
describe('sandbox refusal hint', () => {
  it.live('names `notre config set tools.sandbox`, the key config.set accepts', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'sandbox-hint-' })
      const bound = yield* workspace({ root, tools: { sandbox: { mode: 'enforce', bwrap: '/nonexistent/bwrap' } } })
      const error = yield* Effect.flip(bound.kernel.invoke(shellRun, { command: 'true' }))
      if (error._tag !== 'ShellFailure') return assert.fail(`expected ShellFailure, got ${error._tag}`)
      assert.include(error.hint, `notre config set tools.sandbox '{"mode":"off"}'`)
      assert.notInclude(error.hint, 'plugins.builtin.tools.config')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('on a Linux machine its socket filter was never run on, refuses instead of running without it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'sandbox-arch-' })
      const host = yield* Host
      // Any program that exists: a call that got as far as starting it would leave `ran.txt`.
      const bound = yield* workspace({ root, tools: { sandbox: { mode: 'enforce', bwrap: '/bin/sh' } } }).pipe(
        Effect.provideService(Host, { ...host, platform: 'linux', arch: 'arm64' }),
      )
      const error = yield* Effect.flip(bound.kernel.invoke(shellRun, { command: 'printf ran > ran.txt' }))
      if (error._tag !== 'ShellFailure') return assert.fail(`expected ShellFailure, got ${error._tag}`)
      assert.include(error.message, 'has not been tested on Linux arm64; the command did not run')
      assert.include(error.hint, `notre config set tools.sandbox '{"mode":"off"}'`)
      assert.isFalse(yield* fs.exists(`${root}/ran.txt`))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
