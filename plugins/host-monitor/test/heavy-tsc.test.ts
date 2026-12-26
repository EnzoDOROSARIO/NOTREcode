import { assert, describe, it } from '@effect/vitest'
import { HeavyTsc } from '../src/heavy-tsc.ts'

const native = '/Users/me/dev/repo/node_modules/.pnpm/@typescript+typescript-darwin-arm64@7.0.2/node_modules/@typescript/typescript-darwin-arm64/lib/tsc'
const gib = 1024 * 1024

describe('heavy tsc watch', () => {
  const rows = HeavyTsc.parseCommRows(
    [
      '    1     0    9000   9:03.11 launchd          /sbin/launchd',
      '  700     1   80000   1:00.00 claude           /Applications/Claude.app/Contents/MacOS/claude',
      '  710   700    4000   0:00.02 zsh              /bin/zsh',
      `  720   710 ${19 * gib}   4:00.00 tsc              ${native}`,
      `  730   710 ${1 * gib}   0:10.00 tsc              ${native}`,
      `  740   710 ${6 * gib}   0:10.00 tsrs             /usr/local/bin/tsrs`,
      `  750     1 ${5 * gib}   0:10.00 tsc-helper       /opt/tool/tsc-helper`,
    ].join('\n'),
    'darwin',
  )

  it('reads pid, parent, resident KiB, processor time and the executable with its spaces', () => {
    const line = '  42   7  1024   1:02.50 Code Helper (Ren /Applications/Visual Studio Code.app/Contents/MacOS/Code Helper\n'
    assert.deepStrictEqual(HeavyTsc.parseCommRows(line, 'darwin'), [
      { pid: 42, ppid: 7, rssKib: 1024, cpuTimeMs: 62_500, name: 'Code Helper (Ren', comm: '/Applications/Visual Studio Code.app/Contents/MacOS/Code Helper' },
    ])
  })

  it.each([
    ['darwin', '  42   7  1024   0:01.00 node             notre ask private words', 'node'],
    ['linux', '  42   7  1024 00:00:01 notre ask privat', 'notre'],
    ['linux', '  42   7  1024 00:00:01 kworker/0:1-events', 'kworker'],
  ])('names a program on %s without the title it gave itself', (platform, line, name) => {
    assert.deepStrictEqual(
      HeavyTsc.parseCommRows(line, platform).map(row => ({ name: row.name, cpuTimeMs: row.cpuTimeMs })),
      [{ name, cpuTimeMs: 1_000 }],
    )
  })

  it('names each tsc past the threshold with its parent chain, and nothing else', () => {
    assert.deepStrictEqual(HeavyTsc.heavyTscChains({ rows, thresholdKib: 4 * gib }), [
      {
        pid: 720,
        rssKib: 19 * gib,
        comm: native,
        parents: [
          { pid: 710, comm: '/bin/zsh' },
          { pid: 700, comm: '/Applications/Claude.app/Contents/MacOS/claude' },
          { pid: 1, comm: '/sbin/launchd' },
        ],
      },
    ])
  })

  it('stops at a parent that points at itself', () => {
    const looped = HeavyTsc.parseCommRows([`  5   6 ${5 * gib} 00:00:01 tsc`, '  6   6 1 00:00:01 init'].join('\n'), 'linux')
    assert.deepStrictEqual(HeavyTsc.heavyTscChains({ rows: looped, thresholdKib: 4 * gib })[0]?.parents, [{ pid: 6, comm: 'init' }])
  })
})
