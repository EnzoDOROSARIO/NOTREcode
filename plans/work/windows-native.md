# Windows native: `notre` on Windows without WSL

Owner, 2026-12-15: "Make NOTREcode windows compatible … fully windows compatible (without WSL) so I can run it on my
computer." Until now Windows was a host `notre` reached through WSL (`docs/start/windows.md`); plans/03-harness.md listed
Windows as `OPEN` ("no Windows slot, lock or attach path is built") and plans/31-deferred.md as `DEFERRED`. This plan
supersedes both rows. VISION 12.16.

Reference: how other harnesses run natively on Windows (adopt-from-reference, one pass):

| Project | Shell for agent commands | `.cmd` shims | Verdict |
| ------- | ------------------------ | ------------ | ------- |
| Claude Code | Git for Windows' `bin\bash.exe`, found from `git.exe` or `CLAUDE_CODE_GIT_BASH_PATH` | n/a (one binary) | **adopt**: agents are trained on bash, and Git for Windows is already a prerequisite of `git`/`jj` workflows |
| Codex CLI | PowerShell | n/a | **adapt**: PowerShell is the fallback when no Git Bash is installed |
| cross-spawn (MIT, moxystudio) | n/a | resolves `PATHEXT`, runs `.cmd`/`.bat` through `cmd.exe /d /s /c` with caret escaping | **port**: the escaping rules, inside the one spawner decorator |
| Node `shell: true` | `cmd.exe` | — | **reject** for agent and user commands: they are written for a POSIX shell |

## Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| W1  | One spawner decorator (`@notrecode/host/portable-commands`, applied by `PortablePlatform.layer` at every entry point and in the CLI's own platform) fixes every `ChildProcess.make` on Windows: a bare name resolves through `PATH` and `PATHEXT`; an npm or pnpm `.cmd` shim runs as Node on its script (no cmd.exe, so a multi-line argument survives); any other `.cmd`/`.bat` runs through `cmd.exe` with cross-spawn's escaping; a `#!` script found first runs through its interpreter; `/bin/sh`, `sh` and `bash` are the resolved Git Bash; a detached command run through a shell stays attached (Windows gives a detached shell no console); an `env` merges case-insensitively and keeps what Windows needs. It is the identity elsewhere. | DECIDED |
| W2  | The shell for `shell: true`, `shell.run`, supervised processes and terminals on Windows: `NOTRECODE_SHELL`, then Git for Windows' `bash.exe` (beside `git.exe` on `PATH`, then its install folders), then `pwsh`, then Windows PowerShell, then `cmd.exe`. Never `System32\bash.exe` (WSL). The agent loop tells the model which one, on Windows only. | DECIDED |
| W3  | The signal Windows cannot deliver and notrecode sends (`SIGUSR2`) travels through a per-user mailbox directory in the Host adapter, so `notre serve`'s takeover keeps its shape: a letter goes only to a live pid, and a receiver removes unread any letter posted before it started (a pid reused after its owner died); `SIGTERM`/`SIGKILL` stay `TerminateProcess`, a group signal is `taskkill /T /F`, and pid 0 or a negative pid is never signalled (0 is the caller itself on Windows). | DECIDED |
| W4  | A detached child whose output goes to a log file is started by `Host.spawnDetached` with the file as its stdio, on every platform: no `/bin/sh -c 'exec … >>log'`, the pid is the child's own. | DECIDED |
| W5  | `HOME` and `TMPDIR` are set from `USERPROFILE` and `TEMP` at the CLI entry on Windows when absent, so the ~60 readers of `HOME` need no branch. | DECIDED |
| W6  | A checkout holds LF on every platform (`.gitattributes` `* text=auto eol=lf`). | DECIDED |
| W7  | `notre serve install` on Windows registers a per-user Task Scheduler task at logon (no admin). Until then it prints the PowerShell `Register-ScheduledTask` line that does it: `schtasks /Create /SC ONLOGON` answers "Access denied" without elevation, the per-user logon trigger does not (checked on Windows 11, 2026-12-15), and the line lifts the default 72-hour limit. | OPEN |
| W8  | Release binaries for `windows-x64` (`notre-windows-x64.exe`) and `install.ps1` (`irm …/cli/install.ps1 \| iex`, no admin, user `PATH`); `windows.ps1` stays the WSL setup. | DECIDED |
| W9  | An OS sandbox for `shell.run` on Windows (AppContainer / restricted token); `tools.sandbox` refuses there meanwhile. | DEFERRED |
| W10 | Windows Credential Manager secret store; the plain-file store relies on the profile folder's ACL, and its mode check is skipped where the separator is `\`. | DEFERRED |
| W11 | Paths are compared as platform-neutral strings: `PortablePaths.isAbsolute` (drive letters, `\`, UNC) replaces `startsWith('/')`, `FileUrls.toPath` replaces `new URL(…).pathname`, folder names split on either separator. | DECIDED |
| W12 | Windows' transient file locks: `rename` and `remove` retry `EPERM`/`EACCES`/`EBUSY` for up to 2 s (`PortableFileSystem`), as graceful-fs does. | DECIDED |

## Progress

| Chunk | What | State |
| ----- | ---- | ----- |
| 1 | `.gitattributes`, entry environment (W5, W6) | landed on the branch |
| 2 | Host: Windows signals, tree kill, `spawnDetached` (W3, W4) | landed; `notre serve --restart` and `notre server restart/status/stop` proven on Windows 11 |
| 3 | Spawner decorator and shell resolution (W1, W2), wired at every entry, npm shims, `#!` scripts | landed; `packages/host/test/*` |
| 4 | `findOnPath`/`PathLookup` with `PATHEXT`; secrets and credentials without mode bits; daemon attach and takeover | landed |
| 5 | Processes supervisor pty (ConPTY under Node and Bun), editors, `shell.run` in Git Bash, the model told which shell | landed; `pty-runtime.system.test.ts` |
| 6 | Paths (W11), the web UI's stylesheet on Windows, projects rail, file locks (W12) | landed |
| 7 | Windows binary build, `install.ps1`, release workflow (W8); `serve install` hint (W7 open) | landed; `install-windows.system.test.ts` |
| 8 | Unit suite on Windows: the remaining red files are platform assumptions of the tests themselves (POSIX modes, `#!/bin/sh` fixtures, `.pathname`, `/tmp`), listed in the baseline comparison | open: test fixes; CI's non-gating `windows` job (GitHub, `windows-latest`) runs the processes and assist tests and now the host, PATH, installer and harness-inventory Windows tests |

Verified on Windows 11 (x64, French locale): from a checkout, the Node bundle and the compiled `notre-bun-bytecode.exe`:
`status`, `threads list`, `doctor`, `serve` with the styled web UI, `serve --restart` takeover, the shared daemon,
`processes start` (plain and terminal), `secrets set` and `secrets backends`, `accounts detect`/`adopt`/`list` (Claude Code
authenticated through `claude.exe`), and `verification/src/scratch/main.ts smoke` (a scripted turn whose `shell_run`
writes a file through Git Bash). Not verified: a real model turn through a subscription CLI (it spends tokens), the TUI
in Windows Terminal, and Windows on Arm.

Resume here: chunk 8 — run the unit project on Windows (`--shard i/12`), fix the test fixtures that assume POSIX, and
widen CI's `windows` job as files turn green; then W7.
