import { quoteShell, type ShellText } from './shell-words.ts'

/**
 * The shell a CLI is given in place of its own while its thread only reads. The CLI starts it for every command, after
 * every hook has changed the command, so nothing that rewrites a command gets around it: a program in `/bin/sh` that
 * starts the real shell inside the reading sandbox, with the arguments it was given.
 *
 * Claude Code needs two files of its own written by that shell, and they are the only ones outside the temporary folder:
 * the folder a command ended in (`claude-<id>-cwd`, the last word of each command line), and the snapshot of the person's
 * shell settings (`shell-snapshots/snapshot-<id>.sh`), whose script starts with a line of Claude Code's own. The agent
 * writes neither the start nor the end of a command line, so it cannot name another file here.
 */

const text = (value: string): ShellText => ({ text: value })

/** The words `readingProgram` leaves for the sandbox to use, in the program's own variables. */
export const programWords = {
  /** Where the CLI starts the command: it moves with each `cd`. */
  cwd: text('"$PWD"'),
  arguments: text('"$@"'),
  /** bubblewrap's words for the one more writable file, or none. */
  binds: text('${also:+--bind "$also" "$also"}'),
  /** `sandbox-exec`'s: the profile reads the parameter `ALSO`, which has to exist. */
  parameter: text('"ALSO=${also:-/dev/null}"'),
} as const

const snapshotStart = "\\builtin echo '--- claude-code-snapshot-started ---'"

export const readingProgram = (options: {
  /** What each command line starts with, in the words of bash and zsh. */
  readonly prelude: string
  /** The CLI's own temporary folder (`CLAUDE_CODE_TMPDIR`), a real path that the command cannot write in. */
  readonly cliFolder: string
  /** The command line that runs `"$@"` in the sandbox. */
  readonly sandboxed: string
}) =>
  [
    '#!/bin/sh',
    `prelude=${quoteShell(options.prelude)}`,
    `folder=${quoteShell(options.cliFolder)}`,
    'also=; line=; nl=$(printf "\\n."); nl=${nl%.}',
    'for word do line=$word; done',
    // Leading blanks only: the marker has to be the first thing of the script.
    'start=${line#"${line%%[![:space:]]*}"}',
    `case $start in ${quoteShell(snapshotStart)}*)`,
    'prelude=',
    'also=${start#*SNAPSHOT_FILE=}; also=${also%%"$nl"*}',
    'name=${also#"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/shell-snapshots/snapshot-"}',
    'case $name in "$also"|*[!A-Za-z0-9.-]*) also=;; esac',
    ';; *)',
    'name=${line##*"pwd -P >| $folder/claude-"}',
    'case $name in "$line"|*[!0-9a-z-]*) ;; *-cwd) also=$folder/claude-$name;; esac',
    ';; esac',
    // The sandbox matches and binds real paths, and only a file that is there.
    'if [ -n "$also" ]; then also=$(cd -P "${also%/*}" && pwd)/${also##*/} && : >> "$also" || also=; fi',
    'if [ "$1" = -c ]; then',
    'count=$#; at=0',
    'for word do at=$((at+1)); [ "$at" = 1 ] && set --; [ "$at" = "$count" ] && word=$prelude$word; set -- "$@" "$word"; done',
    'fi',
    options.sandboxed,
    '',
  ].join('\n')
