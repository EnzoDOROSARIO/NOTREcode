import { Effect } from 'effect'
import { type LaunchFileHome, LaunchFiles, type LocalLaunch, plainLaunch } from './launch-files.ts'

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
  /** The variable that names the script; a script that cannot be written names none, and the shell keeps its own behaviour. */
  static prepare(home: LaunchFileHome): Effect.Effect<LocalLaunch> {
    return LaunchFiles.put({ ...home, name: 'claude-env.sh', content: script }).pipe(
      Effect.map(file => ({ args: [], environment: { CLAUDE_ENV_FILE: file } })),
      Effect.catch(error =>
        Effect.logWarning('the shell script of Claude Code turns could not be written; zsh will refuse a pattern that matches no file', {
          error: String(error),
          hint: 'Make the NOTREcode home writable, then start another turn.',
        }).pipe(Effect.as(plainLaunch)),
      ),
    )
  }
}
