import { describe, expect, it } from '@effect/vitest'
import { foregroundCommands } from '../src/foreground.ts'

/**
 * Closing a terminal asks first only while its shell runs something (the lead's review of round 33, VS Code and iTerm):
 * the foreground process group of the terminal, when it is not the shell's own. Rows as macOS and Linux `ps` print them.
 */
const table = (tpgid: number) =>
  [
    `  100   100 ${tpgid} /bin/zsh`,
    `  101   101   100 /usr/local/bin/gitstatusd-darwin-arm64`,
    `  200   200 ${tpgid} /opt/homebrew/bin/node`,
    `  201   200 ${tpgid} /opt/homebrew/Cellar/node/24/bin/node`,
    `  202   200 ${tpgid} esbuild`,
    `  300   300   300 -zsh`,
  ].join('\n')

describe("a terminal's foreground commands", () => {
  it('are none while the shell sits at its prompt, whatever helpers it started in other groups', () => {
    expect(foregroundCommands({ table: table(100), shell: 100 })).toEqual([])
  })

  it('name what took the foreground from the shell, once each', () => {
    expect(foregroundCommands({ table: table(200), shell: 100 })).toEqual(['node', 'esbuild'])
  })

  it('are none when the shell is not in the table or has no terminal', () => {
    expect(foregroundCommands({ table: table(200), shell: 999 })).toEqual([])
    expect(foregroundCommands({ table: '  100   100    -1 zsh', shell: 100 })).toEqual([])
  })
})
