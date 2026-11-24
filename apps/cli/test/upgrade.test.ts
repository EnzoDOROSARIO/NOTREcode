import { describe, expect, it } from '@effect/vitest'
import { compareVersions, detectInstallation } from '../src/lkg/install-kind.ts'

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
