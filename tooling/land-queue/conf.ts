/**
 * The queue's two config files as `setup-lander.sh` writes them: `<key>=<printf %q value>` lines and ordered
 * `host <name>[,ssh=…][,config=…][,cmd=…]` lines. One reader for the tools main-check and main-system need, so a
 * shell-quoted path, a comma in `cmd=` or a comment is read the same way everywhere.
 */

export interface QueueConf {
  /** One decoded key, or undefined when the file does not set it. */
  readonly get: (key: string) => string | undefined
  /** Every `host …` line, in failover order, still raw. */
  readonly hosts: ReadonlyArray<string>
}

export interface QueueHost {
  readonly name: string
  readonly ssh: string
  readonly config: string
  /** `cmd=` is last on a host line and may hold commas and spaces. */
  readonly command: string
}

export class QueueConfRules {
  /** One `printf %q` word back to its text: backslash escapes, '…', "…" and $'…'. */
  static unquoteShell = (word: string): string => {
    let out = ''
    let index = 0
    const ansi = new Map([
      ['n', '\n'],
      ['t', '\t'],
      ['r', '\r'],
      ['a', '\u0007'],
      ['e', '\u001B'],
    ])
    while (index < word.length) {
      const char = word[index] ?? ''
      if (char === '\\') {
        out += word[index + 1] ?? ''
        index += 2
      } else if (char === "'") {
        const end = word.indexOf("'", index + 1)
        const stop = end === -1 ? word.length : end
        out += word.slice(index + 1, stop)
        index = stop + 1
      } else if (char === '$' && word[index + 1] === "'") {
        index += 2
        while (index < word.length && word[index] !== "'") {
          if (word[index] === '\\') {
            const next = word[index + 1] ?? ''
            out += ansi.get(next) ?? next
            index += 2
          } else {
            out += word[index] ?? ''
            index++
          }
        }
        index++
      } else if (char === '"') {
        index++
        while (index < word.length && word[index] !== '"') {
          if (word[index] === '\\' && '"\\$`'.includes(word[index + 1] ?? '')) {
            out += word[index + 1] ?? ''
            index += 2
          } else {
            out += word[index] ?? ''
            index++
          }
        }
        index++
      } else {
        out += char
        index++
      }
    }

    return out
  }

  /** A value as a POSIX shell word: bare when every character is safe, single-quoted otherwise. */
  static quote = (value: string): string => (value !== '' && /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`)

  static parse = (text: string): QueueConf => {
    const keys = new Map<string, string>()
    const hosts: Array<string> = []
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/u, '')
      if (line === '' || line.startsWith('#')) continue
      if (line.startsWith('host ')) {
        hosts.push(line.slice('host '.length))
        continue
      }
      const eq = line.indexOf('=')
      if (eq > 0) keys.set(line.slice(0, eq), QueueConfRules.unquoteShell(line.slice(eq + 1)))
    }

    return {
      get: key => keys.get(key),
      hosts,
    }
  }

  /** One `host …` line: the name, its ssh alias, its lander.conf path and its land command. */
  static host = (spec: string): QueueHost => {
    const name = spec.split(',')[0] ?? ''
    let rest = spec.slice(name.length + 1)
    let command = ''
    const at = rest.indexOf('cmd=')
    if (at !== -1) {
      command = rest.slice(at + 'cmd='.length)
      rest = rest.slice(0, at)
    }
    const pairs = new Map<string, string>()
    for (const pair of rest.split(/[ ,]/u)) {
      const eq = pair.indexOf('=')
      if (eq > 0) pairs.set(pair.slice(0, eq), pair.slice(eq + 1))
    }

    return { name, ssh: pairs.get('ssh') ?? name, config: pairs.get('config') ?? '', command }
  }

  /** The command that runs one script on a host: over ssh, or in this host's own shell when its line says `ssh=local`. */
  static shell = (input: {
    readonly ssh: string
    readonly script: string
    readonly options: ReadonlyArray<string>
  }): readonly [command: string, args: ReadonlyArray<string>] =>
    input.ssh === 'local' ? ['bash', ['-c', input.script]] : ['ssh', [...input.options, input.ssh, input.script]]

  /** A file on a host as scp names it; on this host (`ssh=local`) a plain path, which scp copies without a connection. */
  static place = (ssh: string, file: string): string => (ssh === 'local' ? file : `${ssh}:${file}`)
}
