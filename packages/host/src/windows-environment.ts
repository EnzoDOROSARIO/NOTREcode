/** A process environment as a snapshot reads it: a variable may be absent. */
export type Environment = Readonly<Record<string, string | undefined>>

/** A Windows variable, read the way Windows reads it: names are case-insensitive (`Path` is `PATH`). */
const environmentValue = (env: Environment, name: string): string | undefined => {
  const direct = env[name]
  if (direct !== undefined) return direct
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) if (key.toLowerCase() === wanted) return value
  return undefined
}

/**
 * The variables Windows itself needs in any process: Node cannot open a socket or seed its random source without
 * `SystemRoot`, and `cmd.exe` and every `.cmd` shim read `ComSpec` and `PATHEXT`. A child given an environment of its own
 * keeps these few when that environment leaves them out; they say where Windows lives, nothing about the user.
 */
const essentials = ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT'] as const

/** `own`, plus each Windows essential it lacks, read from `inherited`. */
const withEssentials = <V>(inherited: Environment, own: Readonly<Record<string, V>> | undefined) => {
  const result: { [name: string]: V | string } = {}
  Object.assign(result, own)
  const present = new Set(Object.keys(result).map(name => name.toLowerCase()))
  for (const name of essentials) {
    const value = environmentValue(inherited, name)
    if (value !== undefined && !present.has(name.toLowerCase())) result[name] = value
  }
  return result
}

/** What Windows starts a bare name with, when `PATHEXT` is unset. */
const defaultPathExtensions = ['.COM', '.EXE', '.BAT', '.CMD']

/** The extension of a file name's last segment, upper-cased with its dot; `''` for none or a dotfile. */
const extensionOf = (name: string): string => {
  const base = name.slice(Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toUpperCase()
}

/**
 * The file names a bare `command` may have on Windows, in the order `cmd.exe` tries them: as typed when its extension is
 * in `pathExt` (the `PATHEXT` value), else the name with each extension lower-cased in turn. An unset or empty `pathExt`
 * means `.COM;.EXE;.BAT;.CMD`.
 */
const executableNames = (command: string, pathExt: string | undefined): ReadonlyArray<string> => {
  const listed = (pathExt ?? '')
    .split(';')
    .map(extension => extension.trim().toUpperCase())
    .filter(extension => extension.startsWith('.'))
  const extensions = listed.length > 0 ? listed : defaultPathExtensions
  const typed = extensionOf(command)
  return typed !== '' && extensions.includes(typed) ? [command] : extensions.map(extension => `${command}${extension.toLowerCase()}`)
}

/** What a Windows child process needs from its environment, shared by the spawner decorator and `Host.spawnDetached`. */
export class WindowsEnvironment {
  static readonly environmentValue = environmentValue
  static readonly essentials = essentials
  static readonly withEssentials = withEssentials
  static readonly extensionOf = extensionOf
  static readonly executableNames = executableNames
}
