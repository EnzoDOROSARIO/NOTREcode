import { Effect, FileSystem, Option, Path, Redacted } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Environment, WindowsEnvironment } from './windows-environment.ts'

const { environmentValue, essentials: windowsEssentials } = WindowsEnvironment

/**
 * Commands written for macOS and Linux, run unchanged on Windows (plans/work/windows-native.md W1, W2).
 *
 * Node on Windows starts only `.exe` and `.com` files by name, so `npm`, `pnpm`, `codex` and every other npm-installed
 * CLI (a `.cmd` shim) fail with ENOENT, and `shell: true` means `cmd.exe`, where a command written for `/bin/sh` breaks.
 * `portableCommands` decorates the platform's `ChildProcessSpawner` once, at each entry point, so every
 * `ChildProcess.make` in notrecode keeps its POSIX meaning: a bare name resolves through `PATH` and `PATHEXT` the way a
 * shell resolves it, a `.cmd`/`.bat` runs through `cmd.exe` with each argument escaped, `shell: true` runs the resolved
 * POSIX shell (Git for Windows' bash) or PowerShell, a detached child gets no console window, and an `env` merges with
 * the inherited one case-insensitively (`Path` and `PATH` are one variable). Off Windows it is the platform's spawner.
 */

// The escaping cross-spawn applies before handing a command line to `cmd.exe` (MIT, (c) 2018 Made With MOXY Lda,
// https://github.com/moxystudio/node-cross-spawn lib/util/escape.js), reimplemented here: `cmd.exe /s /c` reads carets
// before quotes, so every metacharacter is escaped, and a `node_modules/.bin` shim re-parses `%*` once more.
const metaCharacters = /([()\][%!^"`<>&|;, *?])/gu

const escapeCommand = (command: string): string => command.replace(metaCharacters, '^$1')

const escapeArgument = (argument: string, doubleEscape: boolean): string => {
  // A run of backslashes before a quote doubles and the quote is escaped; a run at the end doubles (it precedes the
  // closing quote added below); every other backslash is literal (https://qntm.org/cmd).
  let quoted = argument.replace(/(?=(\\+?)?)\1"/gu, '$1$1\\"').replace(/(?=(\\+?)?)\1$/u, '$1$1')
  quoted = `"${quoted}"`.replace(metaCharacters, '^$1')
  return doubleEscape ? quoted.replace(metaCharacters, '^$1') : quoted
}

const cmdShim = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/iu

/**
 * The line `cmd.exe /d /s /c "<line>"` runs to start a `.cmd` or `.bat` file with these arguments, each one reaching the
 * script as one literal word.
 */
const cmdCommandLine = (file: string, args: ReadonlyArray<string>): string =>
  [escapeCommand(file), ...args.map(argument => escapeArgument(argument, cmdShim.test(file)))].join(' ')

const defaultPathExtensions = ['.COM', '.EXE', '.BAT', '.CMD']

const extensionOf = (name: string): string => {
  const base = name.slice(Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toUpperCase()
}

const isFile = (fs: FileSystem.FileSystem, candidate: string) =>
  fs.stat(candidate).pipe(
    Effect.map(info => info.type === 'File'),
    Effect.orElseSucceed(() => false),
  )

/**
 * The file a bare command name starts on Windows, searched the way `cmd.exe` searches it: each `PATH` directory in order,
 * the name as typed when its extension is in `PATHEXT`, else the name with each `PATHEXT` extension. A name with a
 * directory part resolves against `cwd` only. `None` when nothing matches.
 */
const findWindowsExecutable = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  Effect.fnUntraced(function* (input: {
    readonly command: string
    readonly env: Environment
    readonly cwd?: string | undefined
    /**
     * Also answer a directory's extensionless file when it has no `PATHEXT` match (a `#!` script, as Git Bash and a POSIX
     * shell would run it): the spawner runs it through its interpreter (`shebangOf`).
     */
    readonly scripts?: boolean | undefined
  }) {
    const extensions = (environmentValue(input.env, 'PATHEXT') ?? '')
      .split(';')
      .map(extension => extension.trim().toUpperCase())
      .filter(extension => extension.startsWith('.'))
    const known = extensions.length > 0 ? extensions : defaultPathExtensions
    const typed = extensionOf(input.command)
    const names = typed !== '' && known.includes(typed) ? [input.command] : known.map(extension => `${input.command}${extension.toLowerCase()}`)
    const hasDirectory = /[\\/]/u.test(input.command)
    const directories = hasDirectory
      ? [input.cwd === undefined ? deps.path.resolve('.') : deps.path.resolve(input.cwd)]
      : (environmentValue(input.env, 'PATH') ?? '')
          .split(';')
          .map(directory => directory.trim().replace(/^"(.*)"$/u, '$1'))
          .filter(directory => directory.length > 0)
    for (const directory of directories) {
      for (const name of names) {
        const candidate = deps.path.resolve(directory, name)
        if (yield* isFile(deps.fs, candidate)) return Option.some(candidate)
      }
      if (input.scripts === true && !names.includes(input.command)) {
        const script = deps.path.resolve(directory, input.command)
        if (yield* isFile(deps.fs, script)) return Option.some(script)
      }
    }
    return Option.none<string>()
  })

/**
 * The interpreter a `#!` line names, as words to put before the script: `#!/usr/bin/env node` and `#!/usr/bin/node`
 * name `node`, a POSIX shell (`sh`, `bash`, `/usr/bin/env bash`) is the resolved POSIX shell, and `#!/usr/bin/env -S x
 * -y` keeps its flags. `undefined` when the file has no `#!` line.
 */
const shebangOf = (text: string): { readonly program: string; readonly args: ReadonlyArray<string> } | undefined => {
  const line = /^#!([^\r\n]*)/u.exec(text)?.[1]?.trim()
  if (line === undefined || line === '') return undefined
  const words = line.split(/\s+/u)
  const named = words[0] ?? ''
  const viaEnv = named.endsWith('/env')
  const rest = viaEnv ? words.slice(1).filter(word => word !== '-S') : words.slice(1)
  const program = viaEnv ? (rest[0] ?? '') : named.slice(named.lastIndexOf('/') + 1)
  if (program === '') return undefined
  return { program, args: viaEnv ? rest.slice(1) : rest }
}

/** Which language the resolved shell speaks: a command string is handed to it accordingly. */
export type ShellKind = 'posix' | 'powershell' | 'cmd'

export interface ResolvedShell {
  readonly kind: ShellKind
  readonly path: string
}

const kindOfShell = (file: string): ShellKind => {
  const base = file
    .slice(Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/')) + 1)
    .toLowerCase()
    .replace(/\.exe$/u, '')
  if (base === 'pwsh' || base === 'powershell') return 'powershell'
  if (base === 'cmd') return 'cmd'
  return 'posix'
}

/** Git for Windows keeps its launcher in `<root>\bin\bash.exe`, whatever directory of it holds the `git.exe` on PATH. */
const gitBashCandidates = (path: Path.Path, gitExecutable: string): ReadonlyArray<string> => {
  const directory = path.dirname(gitExecutable)
  return [path.resolve(directory, '..', 'bin', 'bash.exe'), path.resolve(directory, '..', '..', 'bin', 'bash.exe')]
}

const cache = new Map<string, ResolvedShell>()

/**
 * The shell a command string runs in on Windows, in this order: `NOTRECODE_SHELL` (a path), Git for Windows' bash (next
 * to the `git.exe` on `PATH`, then its usual install directories), `pwsh`, Windows PowerShell, and `cmd.exe`. Never
 * `System32\bash.exe`, which is WSL's. The answer is kept per `PATH` and `NOTRECODE_SHELL`, since resolving it reads
 * the disk.
 */
const resolveWindowsShell = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  Effect.fnUntraced(function* (env: Environment) {
    const configured = environmentValue(env, 'NOTRECODE_SHELL')
    const key = `${configured ?? ''}\n${environmentValue(env, 'PATH') ?? ''}`
    const known = cache.get(key)
    if (known !== undefined) return known
    const remember = (shell: ResolvedShell) => {
      cache.set(key, shell)
      return shell
    }
    if (configured !== undefined && configured !== '') return remember({ kind: kindOfShell(configured), path: configured })
    const find = findWindowsExecutable(deps)
    const exists = (candidate: string) => isFile(deps.fs, candidate)
    const git = yield* find({ command: 'git.exe', env })
    const programRoots = ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']
      .map(name => environmentValue(env, name))
      .filter((root): root is string => root !== undefined && root !== '')
    const localPrograms = environmentValue(env, 'LOCALAPPDATA')
    const userProfile = environmentValue(env, 'USERPROFILE')
    const bashes = [
      ...(Option.isSome(git) ? gitBashCandidates(deps.path, git.value) : []),
      ...programRoots.map(root => deps.path.join(root, 'Git', 'bin', 'bash.exe')),
      ...(localPrograms === undefined ? [] : [deps.path.join(localPrograms, 'Programs', 'Git', 'bin', 'bash.exe')]),
      ...(userProfile === undefined ? [] : [deps.path.join(userProfile, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe')]),
    ]
    for (const candidate of bashes) if (yield* exists(candidate)) return remember({ kind: 'posix', path: candidate })
    const pwsh = yield* find({ command: 'pwsh.exe', env })
    if (Option.isSome(pwsh)) return remember({ kind: 'powershell', path: pwsh.value })
    for (const root of programRoots) {
      const candidate = deps.path.join(root, 'PowerShell', '7', 'pwsh.exe')
      if (yield* exists(candidate)) return remember({ kind: 'powershell', path: candidate })
    }
    const systemRoot = environmentValue(env, 'SystemRoot') ?? 'C:\\Windows'
    const windowsPowerShell = deps.path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (yield* exists(windowsPowerShell)) return remember({ kind: 'powershell', path: windowsPowerShell })
    return remember({ kind: 'cmd', path: environmentValue(env, 'ComSpec') ?? deps.path.join(systemRoot, 'System32', 'cmd.exe') })
  })

/** PowerShell's `-EncodedCommand`: the script as UTF-16LE in base64, so no quoting rule of the command line touches it. */
const encodePowerShell = (script: string): string => {
  let binary = ''
  for (let index = 0; index < script.length; index++) {
    const code = script.charCodeAt(index)
    binary += String.fromCharCode(code & 0xff, code >> 8)
  }
  return btoa(binary)
}

/** A program and the arguments that start it. */
export interface ShellWords {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

/**
 * The words that run `script` in `shell`: `bash -c`, PowerShell with no profile and the script's own exit code, or
 * `cmd.exe /d /s /c`. A pseudo-terminal or anything else that takes a program and its arguments uses these.
 */
const shellInvocation = (shell: ResolvedShell, script: string): ShellWords => {
  switch (shell.kind) {
    case 'posix':
      return { command: shell.path, args: ['-c', script] }
    case 'powershell':
      // A native command's exit code is the script's, like a POSIX shell's; a failed cmdlet exits 1.
      return {
        command: shell.path,
        args: [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          encodePowerShell(`${script}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`),
        ],
      }
    case 'cmd':
      return { command: shell.path, args: ['/d', '/s', '/c', script] }
  }
}

const unwrap = (word: string | Redacted.Redacted<string>): string => (Redacted.isRedacted(word) ? Redacted.value(word) : word)

/** A POSIX absolute path names a shell that does not exist on Windows: `/bin/sh`, `/bin/bash`, `/usr/bin/env bash`. */
const posixShellPath = /^\/(?:usr\/)?bin\//u

/** A child's environment as a command carries it: a value may be redacted, and `undefined` removes the variable. */
type ChildEnvironment = Record<string, string | Redacted.Redacted<string> | undefined>

const mergedEnvironment = (inherited: Environment, own: ChildProcess.CommandOptions['env']) => {
  const merged: ChildEnvironment = {}
  Object.assign(merged, inherited)
  const names = new Map(Object.keys(merged).map(name => [name.toLowerCase(), name]))
  for (const [name, value] of Object.entries(own ?? {})) {
    const existing = names.get(name.toLowerCase())
    if (existing !== undefined && existing !== name) delete merged[existing]
    merged[name] = value
    names.set(name.toLowerCase(), name)
  }
  return merged
}

const withEssentials = (inherited: Environment, own: Readonly<ChildEnvironment> | undefined) => {
  const result: ChildEnvironment = {}
  Object.assign(result, own)
  const present = new Set(Object.keys(result).map(name => name.toLowerCase()))
  for (const name of windowsEssentials) {
    const value = environmentValue(inherited, name)
    if (value !== undefined && !present.has(name.toLowerCase())) result[name] = value
  }
  return result
}

const plainEnvironment = (env: ChildEnvironment): Environment =>
  Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [[name, unwrap(value)] as const])))

/**
 * The program an npm or pnpm `.cmd` shim starts, read from the shim: npm's cmd-shim ends with
 * `"%_prog%" "%dp0%\node_modules\…\cli.js" %*`, pnpm's with `node "%~dp0\..\pkg\bin\cli" %*` after setting
 * `NODE_PATH`. Node is the one beside the shim when there is one (`%dp0%\node.exe`), else the one on `PATH`; a shim whose
 * target is itself a program runs that program. `undefined` for any other batch file, which `cmd.exe` then runs.
 */
const nodeShimOf = Effect.fnUntraced(function* (
  deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path },
  input: {
    readonly file: string
    readonly env: Environment
    readonly find: (input: { readonly command: string; readonly env: Environment }) => Effect.Effect<Option.Option<string>>
  },
) {
  const text = yield* deps.fs.readFileString(input.file).pipe(Effect.orElseSucceed(() => ''))
  if (text.length > 16_384) return undefined
  const target = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/iu.exec(text)?.[1]
  if (target === undefined) return undefined
  const directory = deps.path.dirname(input.file)
  const script = deps.path.resolve(directory, target)
  const nodePath = /SET "NODE_PATH=([^"%]*)"/iu.exec(text)?.[1]
  const typed = extensionOf(script)
  if (typed === '.EXE' || typed === '.COM') return { command: script, args: [], nodePath }
  if (!/%_prog%|\bnode(?:\.exe)?"?\s/iu.test(text)) return undefined
  const beside = deps.path.join(directory, 'node.exe')
  const besideExists = yield* isFile(deps.fs, beside)
  const node = besideExists ? beside : Option.getOrUndefined(yield* input.find({ command: 'node', env: input.env }))
  if (node === undefined) return undefined
  return { command: node, args: [script], nodePath }
})

/** One standard command, rewritten to start on Windows the way it starts on macOS and Linux. */
const portableStandard = (deps: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly inherited: Effect.Effect<Environment>
}): ((command: ChildProcess.StandardCommand) => Effect.Effect<ChildProcess.StandardCommand>) => {
  const find = findWindowsExecutable(deps)
  const resolveShell = resolveWindowsShell(deps)
  return Effect.fnUntraced(function* (command: ChildProcess.StandardCommand) {
    const options = command.options
    const inherited = yield* deps.inherited
    const extendsInherited = options.extendEnv !== false
    // `extendEnv` merges by exact name, so a `PATH` beside the inherited `Path` would reach the child twice; a child that
    // inherits nothing still gets what Windows needs to run it.
    const env = !extendsInherited ? withEssentials(inherited, options.env) : options.env === undefined ? undefined : mergedEnvironment(inherited, options.env)
    // `PATH` and the shell come from the child's own environment: a command that set its `PATH` finds its programs there,
    // and one that names no `PATH` is searched on this process's, as Windows does.
    const lookupEnv = env === undefined ? inherited : extendsInherited ? plainEnvironment(env) : { ...inherited, ...plainEnvironment(env) }
    let base: ChildProcess.CommandOptions = options
    if (env !== options.env) base = { ...base, env, extendEnv: false }
    // A detached child would otherwise open a console window of its own.
    if (options.detached === true && options.windowsHide === undefined) base = { ...base, windowsHide: true }
    /**
     * Windows' detached child has no console at all (`DETACHED_PROCESS`), so the console programs a shell or `cmd.exe`
     * starts get a console of their own, and their output never reaches the pipe this process reads. A command run through
     * a shell stays attached instead, hidden, in this process's tree: it still ends with its scope (Windows stops the whole
     * tree), which is all a supervised session asks of `detached`. A program started directly keeps `detached`.
     */
    const throughShell: ChildProcess.CommandOptions = options.detached === true ? { ...base, detached: false, windowsHide: true } : base
    const shellOption = options.shell
    if (shellOption === true || (typeof shellOption === 'string' && posixShellPath.test(shellOption))) {
      const shell = yield* resolveShell(lookupEnv)
      // `cmd.exe` is what Node runs for `shell: true` itself, with its own quoting: nothing to rewrite.
      if (shell.kind === 'cmd') return ChildProcess.make(command.command, [], { ...throughShell, shell: shell.path })
      const words = shellInvocation(shell, command.command)
      return ChildProcess.make(words.command, [...words.args], { ...throughShell, shell: false })
    }
    if (shellOption !== undefined && shellOption !== false) return ChildProcess.make(command.command, [...command.args], base)
    // `/bin/sh -c …` as a program (an editor hand-off, a scorer) and a bare `sh` or `bash`, which on Windows' PATH can be
    // WSL's `System32\bash.exe`: the resolved POSIX shell runs them, or nothing does and the spawn says so.
    if (posixShellPath.test(command.command) || command.command === 'sh' || command.command === 'bash') {
      const shell = yield* resolveShell(lookupEnv)
      if (shell.kind === 'posix') return ChildProcess.make(shell.path, [...command.args], throughShell)
    }
    const typed = extensionOf(command.command)
    if (typed === '.EXE' || typed === '.COM') return ChildProcess.make(command.command, [...command.args], base)
    const found = yield* find({ command: command.command, env: lookupEnv, cwd: options.cwd, scripts: true })
    if (Option.isNone(found)) return ChildProcess.make(command.command, [...command.args], base)
    const kind = extensionOf(found.value)
    // Anything else found first is a script (`#!`), which a POSIX shell would run here: a test's fake CLI, a script in
    // ~/bin, a `.mjs` named as typed. Its interpreter runs it, rather than Windows going on to a same-named `.exe` further
    // down PATH or refusing a file it cannot execute.
    if (kind !== '.EXE' && kind !== '.COM' && kind !== '.CMD' && kind !== '.BAT') {
      const head = yield* deps.fs.readFileString(found.value).pipe(
        Effect.map(text => text.slice(0, 256)),
        Effect.orElseSucceed(() => ''),
      )
      // The first match stands, as on macOS and Linux: a script nothing can run fails to start rather than letting a
      // same-named program further down PATH answer in its place.
      const unrunnable = ChildProcess.make(found.value, [...command.args], base)
      const shebang = shebangOf(head)
      if (shebang === undefined) return unrunnable
      if (shebang.program === 'sh' || shebang.program === 'bash' || shebang.program === 'dash') {
        const shell = yield* resolveShell(lookupEnv)
        if (shell.kind !== 'posix') return unrunnable
        return ChildProcess.make(shell.path, [...shebang.args, found.value, ...command.args], throughShell)
      }
      const interpreter = yield* find({ command: shebang.program, env: lookupEnv })
      if (Option.isNone(interpreter)) return unrunnable
      return ChildProcess.make(interpreter.value, [...shebang.args, found.value, ...command.args], base)
    }
    if (kind === '.EXE' || kind === '.COM') return ChildProcess.make(found.value, [...command.args], base)
    // An npm or pnpm shim only starts Node on a script: run that directly, so no argument passes through cmd.exe (which
    // cannot carry a newline, the multi-line prompt a CLI is handed) and a stop reaches the CLI itself.
    const shim = yield* nodeShimOf(deps, { file: found.value, env: lookupEnv, find })
    if (shim !== undefined) {
      let options = base
      if (shim.nodePath !== undefined && environmentValue(lookupEnv, 'NODE_PATH') === undefined)
        options = { ...options, env: { ...options.env, NODE_PATH: shim.nodePath } }
      return ChildProcess.make(shim.command, [...shim.args, ...command.args], options)
    }
    // `cmd.exe /d /s /c "<line>"`, verbatim: Node passes the line untouched when `shell` names cmd.exe.
    const comspec = environmentValue(lookupEnv, 'ComSpec') ?? 'C:\\Windows\\System32\\cmd.exe'
    return ChildProcess.make(cmdCommandLine(found.value, command.args.map(unwrap)), [], { ...throughShell, shell: comspec })
  })
}

const portable = (rewrite: (command: ChildProcess.StandardCommand) => Effect.Effect<ChildProcess.StandardCommand>) => {
  const each = (command: ChildProcess.Command): Effect.Effect<ChildProcess.Command> =>
    command._tag === 'StandardCommand'
      ? rewrite(command)
      : Effect.map(Effect.all([each(command.left), each(command.right)]), ([left, right]) => ChildProcess.pipeTo(left, right, command.options))
  return each
}

/**
 * Decorates `spawner` for `platform`: the same spawner off Windows, and on Windows one that rewrites each command as the
 * module comment says before it spawns. `inherited` reads the environment a child inherits (this process's), at each
 * spawn, so a variable set after the decorator was built still reaches the child.
 */
const portableCommands = (options: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly platform: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly inherited: Effect.Effect<Environment>
}): ChildProcessSpawner.ChildProcessSpawner['Service'] => {
  if (options.platform !== 'win32') return options.spawner
  const rewrite = portable(portableStandard(options))
  return ChildProcessSpawner.make(command => Effect.flatMap(rewrite(command), each => options.spawner.spawn(each)))
}

/**
 * Starting commands written for macOS and Linux on Windows: the spawner decorator (`PortablePlatform.layer` applies it at
 * each entry point), the shell it runs `shell: true` in, and the lookups behind both, for the plugins that start a shell
 * themselves (a pseudo-terminal).
 */
export class PortableCommands {
  static readonly portable = portableCommands
  static readonly resolveWindowsShell = resolveWindowsShell
  static readonly shellInvocation = shellInvocation
  static readonly findWindowsExecutable = findWindowsExecutable
  static readonly cmdCommandLine = cmdCommandLine
  static readonly environmentValue = environmentValue
  static readonly shebangOf = shebangOf
}
