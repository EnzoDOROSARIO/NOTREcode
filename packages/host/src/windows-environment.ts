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
const withEssentials = (inherited: Environment, own: Readonly<Record<string, string>>) => {
  const result: Record<string, string> = {}
  Object.assign(result, own)
  const present = new Set(Object.keys(result).map(name => name.toLowerCase()))
  for (const name of essentials) {
    const value = environmentValue(inherited, name)
    if (value !== undefined && !present.has(name.toLowerCase())) result[name] = value
  }
  return result
}

/** What a Windows child process needs from its environment, shared by the spawner decorator and `Host.spawnDetached`. */
export class WindowsEnvironment {
  static readonly environmentValue = environmentValue
  static readonly essentials = essentials
  static readonly withEssentials = withEssentials
}
