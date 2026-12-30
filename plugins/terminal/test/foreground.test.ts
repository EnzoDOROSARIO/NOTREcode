import { describe, expect, it } from '@effect/vitest'
import { foregroundOf, promptProbeOf, readsKeys, shellForegroundOf } from '../src/foreground.ts'
import { isFreshPromptShell, isLineEditorShell } from '../src/shell-reader.ts'

/**
 * Closing a terminal asks first only while its shell runs something (the lead's review of round 33, VS Code and iTerm):
 * the foreground process group of the terminal, when it is not the shell's own. Rows as macOS and Linux `ps` print them.
 */
const table = (tpgid: number) =>
  [
    `  100   100 ${tpgid} ttys003 /bin/zsh`,
    `  101   101   100 ttys003 /usr/local/bin/gitstatusd-darwin-arm64`,
    `  200   200 ${tpgid} ttys003 /opt/homebrew/bin/node`,
    `  201   200 ${tpgid} ttys003 /opt/homebrew/Cellar/node/24/bin/node`,
    `  202   200 ${tpgid} ttys003 esbuild`,
    `  300   300   300 pts/4 -zsh`,
  ].join('\n')

// `stty -a` lines that `readsKeys` reads, as macOS printed them in real pseudo-terminals with TERM=xterm-256color:
// only the `lflags` line and the `cchars` line holding `lnext`. `echo` alone misses the silent questions (`read -s`).
const zshPrompt = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
	lnext = <undef>; min = 1; quit = <undef>; reprint = ^R;`
const zshReadQ = `lflags: -icanon isig iexten echo echoe -echok echoke -echonl echoctl
	eol2 = <undef>; erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const zshReadSilent = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
	eol2 = <undef>; erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const bashPrompt = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
	lnext = <undef>; min = 1; quit = ^\\; reprint = ^R; start = ^Q;`
const bashReadN1 = `lflags: -icanon isig iexten echo echoe -echok echoke -echonl echoctl
	eol2 = <undef>; erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const bashReadSilent = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
	eol2 = <undef>; erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const shPrompt = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
	lnext = <undef>; min = 1; quit = ^\\; reprint = ^R; start = ^Q;`
const kshPrompt = `lflags: -icanon -isig iexten -echo echoe -echok echoke -echonl echoctl
	eol2 = <undef>; erase = ^?; intr = ^C; kill = ^U; lnext = ^@;`
const tcshPrompt = `lflags: -icanon isig -iexten -echo echoe -echok echoke -echonl echoctl
	lnext = <undef>; min = 1; quit = ^\\; reprint = <undef>;`
const cshPrompt = `lflags: -icanon isig -iexten -echo echoe -echok echoke -echonl echoctl
	lnext = <undef>; min = 1; quit = ^\\; reprint = <undef>;`
const fishLike = `lflags: -icanon isig -iexten -echo echoe -echok echoke -echonl echoctl
	eol2 = <undef>; erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`

describe("a terminal's foreground commands", () => {
  it('are none while the shell sits at its prompt, whatever helpers it started in other groups', () => {
    expect(foregroundOf({ table: table(100), shell: 100 })).toEqual({ shell: 'zsh', commands: [], tty: 'ttys003' })
    expect(foregroundOf({ table: table(100), shell: 300 })).toEqual({ shell: 'zsh', commands: [], tty: 'pts/4' })
  })

  it('name what took the foreground from the shell, once each', () => {
    expect(foregroundOf({ table: table(200), shell: 100 })?.commands).toEqual(['node', 'esbuild'])
  })

  it('name the command at the shell’s own pid too, which after exec is not the shell', () => {
    const execd = ['  100   100   100 ttys003 /usr/bin/tmux', '  400   400   400 ttys004 python3'].join('\n')
    expect(foregroundOf({ table: execd, shell: 100 })).toEqual({ shell: 'tmux', commands: [], tty: 'ttys003' })
    expect(foregroundOf({ table: execd, shell: 400 })).toEqual({ shell: 'python3', commands: [], tty: 'ttys004' })
    for (const shell of ['sh', 'bash', 'ash', 'rbash', 'zsh', 'fish', 'ksh', 'mksh', 'tcsh', 'csh', 'yash', 'pwsh']) {
      expect(isLineEditorShell(shell)).toBe(true)
    }
    for (const other of ['tmux', 'ssh', 'python3', 'dash', 'nu', 'elvish']) expect(isLineEditorShell(other)).toBe(false)
    // A new terminal takes the code in `nu` and `elvish` too, but never in a program that is not a shell.
    for (const shell of ['zsh', 'nu', 'elvish']) expect(isFreshPromptShell(shell)).toBe(true)
    for (const other of ['tmux', 'ssh', 'python3', 'cat', 'dash']) expect(isFreshPromptShell(other)).toBe(false)
  })

  it('are unknown, not none, when the shell is not in the table or has no terminal', () => {
    expect(foregroundOf({ table: table(200), shell: 999 })).toBeUndefined()
    expect(foregroundOf({ table: '  100   100    -1 ?? zsh', shell: 100 })).toBeUndefined()
    expect(foregroundOf({ table: '  100   100   100 ?? /bin/zsh', shell: 100 })).toBeUndefined()
    expect(foregroundOf({ table: '  100   100   100 ? -zsh', shell: 100 })).toBeUndefined()
    expect(shellForegroundOf({ row: '  100   100   100 ?? /bin/zsh', shell: 100 })).toEqual({ kind: 'unknown' })
  })

  it('reads macOS and Linux rows alike, from one `ps -p` row or a whole table', () => {
    const mac = '  100   100   100 ttys003 /bin/zsh'
    const linux = '  100   100   100 pts/3 -zsh'
    expect(foregroundOf({ table: mac, shell: 100 })).toEqual({ shell: 'zsh', commands: [], tty: 'ttys003' })
    expect(foregroundOf({ table: linux, shell: 100 })).toEqual({ shell: 'zsh', commands: [], tty: 'pts/3' })
    expect(shellForegroundOf({ row: mac, shell: 100 })).toEqual({ kind: 'own', foreground: { shell: 'zsh', commands: [], tty: 'ttys003' } })
    expect(shellForegroundOf({ row: linux, shell: 100 })).toEqual({ kind: 'own', foreground: { shell: 'zsh', commands: [], tty: 'pts/3' } })
    expect(shellForegroundOf({ row: '  100   100   200 ttys003 /bin/zsh', shell: 100 })).toEqual({ kind: 'other' })
    expect(shellForegroundOf({ row: '  200   200   200 ttys003 /bin/zsh', shell: 100 })).toEqual({ kind: 'unknown' })
    expect(shellForegroundOf({ row: '', shell: 100 })).toEqual({ kind: 'unknown' })
  })

  it('splits the one-program probe into the shell’s row and its terminal modes', () => {
    const row = '  100   100   100 pts/3 -zsh'
    expect(promptProbeOf(`${row}\n${zshPrompt}\n`)).toEqual({ row, modes: `${zshPrompt}\n` })
    expect(promptProbeOf(`${row}\n`)).toEqual({ row, modes: '' })
    expect(promptProbeOf('')).toBeUndefined()
    expect(promptProbeOf('no newline')).toBeUndefined()
    expect(promptProbeOf('\nmodes only')).toBeUndefined()
  })

  // `stty -a` as macOS and Linux print it: a shell that runs its own loop or its rc files holds the foreground too.
  it('are a command line being read only while the terminal hands keys over one by one', () => {
    expect(readsKeys('lflags: -icanon isig iexten -echo echoe', 'bash')).toBe(true)
    expect(readsKeys('isig -icanon -iexten -echo', 'bash')).toBe(true)
    expect(readsKeys('lflags: icanon isig iexten echo echoe', 'bash')).toBe(false)
    expect(readsKeys('isig icanon iexten echo', 'bash')).toBe(false)
  })

  it('tell a line editor from its own one-key questions and silent reads on zsh, bash, sh, ksh and tcsh', () => {
    expect(readsKeys(zshPrompt, 'zsh')).toBe(true)
    expect(readsKeys(zshReadQ, 'zsh')).toBe(false)
    expect(readsKeys(zshReadSilent, 'zsh')).toBe(false)
    expect(readsKeys(bashPrompt, 'bash')).toBe(true)
    expect(readsKeys(bashReadN1, 'bash')).toBe(false)
    expect(readsKeys(bashReadSilent, 'bash')).toBe(false)
    expect(readsKeys(shPrompt, 'sh')).toBe(true)
    expect(readsKeys(kshPrompt, 'ksh')).toBe(true)
    expect(readsKeys(tcshPrompt, 'tcsh')).toBe(true)
    expect(readsKeys(cshPrompt, 'csh')).toBe(true)
    expect(readsKeys(fishLike, 'fish')).toBe(true)
  })

  // Raw mode as cfmakeraw (Node's setRawMode, Neovim) leaves the terminal: isig and iexten off, lnext still ^V.
  const rawMode = 'lflags: -icanon -isig -iexten -echo echoe -echok echoke -echonl echoctl\n\tlnext = ^V; min = 1; quit = <undef>; reprint = ^R;'

  // `nu` and `elvish` read keys in this same raw mode, so the modes cannot tell them from a program; their name does.
  it('refuse raw-mode terminal modes for the shells that keep isig on at their prompt, and keep nu and elvish', () => {
    for (const shell of ['bash', 'sh', 'zsh', 'ksh', 'tcsh', 'csh', 'fish']) expect(readsKeys(rawMode, shell), shell).toBe(false)
    for (const shell of ['nu', 'elvish']) expect(readsKeys(rawMode, shell), shell).toBe(true)
  })

  // `less` and `vim` as the start file runs them: their modes look like a prompt's, but `-echoe` is never on at a prompt.
  const lessModes = 'lnext = <undef>; discard = <undef>; min = 1; time = 0;\n\tisig -icanon iexten -echo -echoe -echok -echonl'
  const vimModes = 'lnext = ^V; discard = ^O; min = 1; time = 0;\n\t-isig -icanon -iexten -echo -echoe echok -echonl'
  const promptShells = ['bash', 'sh', 'zsh', 'ksh', 'tcsh', 'csh', 'fish']

  it('refuse the less and vim modes for every shell but nu and elvish', () => {
    for (const shell of promptShells) {
      expect(readsKeys(lessModes, shell), shell).toBe(false)
      expect(readsKeys(vimModes, shell), shell).toBe(false)
    }
    for (const shell of ['nu', 'elvish']) {
      expect(readsKeys(lessModes, shell), shell).toBe(true)
      expect(readsKeys(vimModes, shell), shell).toBe(true)
    }
  })

  it('refuse -echoe for every shell but nu and elvish, and read a prompt that shows echoe', () => {
    for (const shell of promptShells) {
      expect(readsKeys('lflags: -icanon isig iexten -echo -echoe echok', shell), shell).toBe(false)
      expect(readsKeys('lflags: -icanon isig iexten -echo echoe echok', shell), shell).toBe(true)
    }
  })

  it('take fish’s ^V only with iexten off, so a line editor that keeps iexten on is refused', () => {
    expect(readsKeys('lflags: -icanon isig iexten -echo echoe\n\tlnext = ^V;', 'fish')).toBe(false)
    expect(readsKeys('lflags: -icanon isig -iexten -echo echoe\n\tlnext = ^V;', 'fish')).toBe(true)
    expect(readsKeys('lflags: -icanon isig iexten -echo echoe\n\tlnext = <undef>;', 'fish')).toBe(true)
  })
})
