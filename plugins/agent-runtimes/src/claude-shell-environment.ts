import { Effect, type FileSystem, type Path } from 'effect'

/**
 * Claude Code runs this ahead of every command of its Bash tool, joined to it with `&&`: it must end with status 0 in
 * any shell. zsh refuses a command whose unquoted pattern matches no file, where bash hands the pattern over as written;
 * models write bash, so `grep --include=*.ts …; ls` answered with the `ls` alone. Counted over 2026-12-17..23: about
 * 3,700 refused commands in 310 threads, most of them not reported as errors.
 */
const script = `if [ -n "\${ZSH_VERSION-}" ]; then setopt NO_NOMATCH; fi
`

/** What a Claude Code launch on this machine adds so its shell reads a command the way the model wrote it. */
export class ClaudeShellEnvironment {
  /**
   * Writes the script under the installation's home when it is missing or differs, and answers the variable that names it.
   * Read before each launch, since a CLI that cannot read the file it was given may refuse its commands: a file that
   * cannot be written names none, and the turn runs with the shell's own behaviour. It is moved into place, so a CLI
   * reading it at that moment sees the whole script.
   */
  static prepare(input: {
    readonly fs: FileSystem.FileSystem
    readonly path: Path.Path
    readonly home: string
  }): Effect.Effect<Readonly<Record<string, string>>> {
    const { fs, path } = input
    const directory = path.join(input.home, 'shell')
    const file = path.join(directory, 'claude-env.sh')
    const write = Effect.scoped(
      Effect.gen(function* () {
        yield* fs.makeDirectory(directory, { recursive: true })
        const staging = yield* fs.makeTempDirectoryScoped({ directory, prefix: 'claude-env-' })
        const staged = path.join(staging, 'claude-env.sh')
        yield* fs.writeFileString(staged, script)
        yield* fs.rename(staged, file)
      }),
    )

    return fs.readFileString(file).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap(current => (current === script ? Effect.void : write)),
      Effect.as({ CLAUDE_ENV_FILE: file }),
      Effect.catch(error =>
        Effect.logWarning('the shell script of Claude Code turns could not be written; zsh will refuse a pattern that matches no file', {
          file,
          error: String(error),
          hint: 'Make the NOTREcode home writable, then start another turn.',
        }).pipe(Effect.as({})),
      ),
    )
  }
}
