import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { compareVersions, detectInstallation, type Installation } from '../src/lkg/install-kind.ts'
import { runUpdate } from '../src/lkg/run-update.ts'

const checkout = '/work/maocode'

describe('mao upgrade: install kind', () => {
  it.each([
    {
      name: 'a source checkout',
      facts: {
        script: `${checkout}/apps/cli/src/main.ts`,
        execPath: '/usr/bin/node',
        moduleUrl: `file://${checkout}/apps/cli/src/commands/upgrade.ts`,
        checkout,
      },
      kind: 'source',
      builds: true,
    },
    {
      name: 'the bundle built in a checkout',
      facts: {
        script: `${checkout}/apps/cli/dist/mao.mjs`,
        execPath: '/usr/bin/node',
        moduleUrl: `file://${checkout}/apps/cli/dist/chunks/upgrade.mjs`,
        checkout,
      },
      kind: 'source',
      builds: true,
    },
    {
      name: 'a global npm install, even when run inside a checkout',
      facts: {
        script: '/usr/lib/node_modules/@maocode/cli/dist/mao.mjs',
        execPath: '/usr/bin/node',
        moduleUrl: 'file:///usr/lib/node_modules/@maocode/cli/dist/chunks/upgrade.mjs',
        checkout: undefined,
      },
      kind: 'npm',
      builds: false,
    },
    {
      name: 'a Bun-compiled binary',
      facts: { script: undefined, execPath: '/home/me/.local/bin/mao', moduleUrl: 'file:///$bunfs/root/mao', checkout: undefined },
      kind: 'bun-binary',
      builds: false,
    },
    {
      name: 'a nix package',
      facts: {
        script: '/nix/store/abc-maocode-0.1.0/lib/mao.mjs',
        execPath: '/nix/store/def-nodejs-24/bin/node',
        moduleUrl: 'file:///nix/store/abc-maocode-0.1.0/lib/chunks/upgrade.mjs',
        checkout: undefined,
      },
      kind: 'nix',
      builds: false,
    },
  ] as const)('recognizes $name', ({ facts, kind, builds }) => {
    const installation = detectInstallation(facts)
    expect(installation.kind).toBe(kind)
    expect(installation.builds).toBe(builds)
    expect(installation.update.length).toBeGreaterThan(0)
  })

  it('pnpm global installs get the pnpm command', () => {
    const installation = detectInstallation({
      script: '/home/me/.local/share/pnpm/global/5/node_modules/@maocode/cli/dist/mao.mjs',
      execPath: '/usr/bin/node',
      moduleUrl: 'file:///home/me/.local/share/pnpm/global/5/node_modules/@maocode/cli/dist/mao.mjs',
      checkout: undefined,
    })
    expect(installation.update).toEqual(['pnpm add --global @maocode/cli@latest'])
  })

  it('orders versions numerically and ignores pre-release suffixes', () => {
    expect(compareVersions('0.0.2', '0.0.1')).toBe(1)
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1)
    expect(compareVersions('1.0.0', '1.0')).toBe(0)
    expect(compareVersions('0.0.1-abc', '0.0.1')).toBe(0)
    expect(compareVersions('0.0.1', '0.1.0')).toBe(-1)
  })
})

describe('mao upgrade --run', () => {
  it('names one runnable command per kind; a checkout and an unknown install have none', () => {
    const npm = detectInstallation({
      script: '/usr/lib/node_modules/@maocode/cli/dist/mao.mjs',
      execPath: '/usr/bin/node',
      moduleUrl: 'file:///usr/lib/node_modules/@maocode/cli/dist/chunks/upgrade.mjs',
      checkout: undefined,
    })
    expect(npm.run).toEqual(['npm', 'install', '--global', '@maocode/cli@latest'])
    const pnpm = detectInstallation({
      script: '/home/me/.local/share/pnpm/global/5/node_modules/@maocode/cli/dist/mao.mjs',
      execPath: '/usr/bin/node',
      moduleUrl: 'file:///home/me/.local/share/pnpm/global/5/node_modules/@maocode/cli/dist/mao.mjs',
      checkout: undefined,
    })
    expect(pnpm.run).toEqual(['pnpm', 'add', '--global', '@maocode/cli@latest'])
    const nix = detectInstallation({ script: '/nix/store/abc-maocode/lib/mao.mjs', execPath: '/usr/bin/node', moduleUrl: 'file:///x', checkout: undefined })
    expect(nix.run).toEqual(['nix', 'profile', 'upgrade', '--regex', '.*maocode.*'])
    const binary = detectInstallation({ script: undefined, execPath: '/bin/mao', moduleUrl: 'file:///$bunfs/root/mao', checkout: undefined })
    expect(binary.run).toBeNull()
    const rebuilt = detectInstallation({ script: undefined, execPath: '/bin/mao', moduleUrl: 'file:///$bunfs/root/mao', checkout })
    expect(rebuilt.run?.slice(-2)).toEqual([checkout, '/bin/mao'])
    expect(detectInstallation({ script: `${checkout}/apps/cli/src/main.ts`, execPath: '/usr/bin/node', moduleUrl: 'file:///x', checkout }).run).toBeNull()
  })

  it.effect('prints the command without --yes and runs it with --yes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-upgrade-run-' })
      const marker = path.join(dir, 'updated')
      const installation: Installation = { kind: 'npm', evidence: 'test', update: [], builds: false, run: ['/usr/bin/touch', marker] }
      const printed = yield* runUpdate({ installation, yes: false, cwd: dir })
      assert.deepStrictEqual(printed, { command: `/usr/bin/touch ${marker}`, ran: false, exitCode: null, output: '' })
      assert.isFalse(yield* fs.exists(marker), 'nothing runs before the confirm')
      const ran = yield* runUpdate({ installation, yes: true, cwd: dir })
      assert.deepInclude(ran, { ran: true, exitCode: 0 })
      assert.isTrue(yield* fs.exists(marker))
      const failing = yield* runUpdate({ installation: { ...installation, run: ['/bin/sh', '-c', 'echo nope >&2; exit 3'] }, yes: true, cwd: dir })
      assert.deepInclude(failing, { ran: true, exitCode: 3, output: 'nope\n' })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
