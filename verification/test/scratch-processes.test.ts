import { describe, expect, it } from '@effect/vitest'
import { Scratch } from '../src/scratch/instance.ts'

const dir = '/private/var/folders/x/T/notrecode-verify-abc'

/** The `ps` the 2026-11-25 report saw: the verifier's own `bash -c … --dir <dir>` was counted as a leftover. */
const listing = [
  `   80     1 /usr/bin/agent-harness`,
  `   90    80 bash -c node verification/src/scratch/main.ts down --dir ${dir}`,
  `  100    90 node verification/src/scratch/main.ts down --dir ${dir}`,
  `  110   100 ps -axo pid=,ppid=,command=`,
  `  200     1 node -e setInterval(() => {}, 1000) ${dir}/home`,
  `  300     1 /bin/sh -c sleep 999 ${dir}`,
  `  301   300 sleep 999 ${dir}`,
  `  400     1 node unrelated.js /somewhere/else`,
].join('\n')

describe('scratch teardown leftovers', () => {
  it('ignores the verifier, the shell that launched it and what it spawned', () => {
    const processes = Scratch.parseProcesses(listing).filter(entry => entry.pid !== 200 && entry.pid !== 300 && entry.pid !== 301)
    expect(Scratch.strayProcesses({ processes, self: 100, dir })).toEqual([])
  })

  it('still reports a real process naming the dir, and the child of a shell wrapper', () => {
    const stray = Scratch.strayProcesses({ processes: Scratch.parseProcesses(listing), self: 100, dir })
    expect(stray.map(entry => entry.pid)).toEqual([200, 301])
  })
})

describe('scratch owner', () => {
  const chain = [
    `   80     1 /usr/bin/agent-harness --session helper`,
    `   85    80 /bin/zsh -c pnpm run verify up`,
    `   88    85 pnpm run verify up`,
    `   90    88 bash -c node verification/src/scratch/main.ts up`,
    `  100    90 node verification/src/scratch/main.ts up`,
  ].join('\n')

  it('skips the sh -c wrappers and script runners and picks the agent that asked', () => {
    expect(Scratch.ownerFromProcesses({ processes: Scratch.parseProcesses(chain), self: 100, explicit: undefined })?.pid).toBe(80)
  })

  it('takes --owner as given, and finds nothing for a pid that does not run', () => {
    const processes = Scratch.parseProcesses(chain)
    expect(Scratch.ownerFromProcesses({ processes, self: 100, explicit: 85 })?.command).toBe('/bin/zsh -c pnpm run verify up')
    expect(Scratch.ownerFromProcesses({ processes, self: 100, explicit: 4242 })).toBeUndefined()
  })
})
