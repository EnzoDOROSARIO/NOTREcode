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
| W1  | One spawner decorator (`@notrecode/host` `portableCommands`) fixes every `ChildProcess.make` on Windows: a bare name that resolves to a `.cmd`/`.bat` on `PATH` runs through `cmd.exe` with cross-spawn's escaping, `shell: true` runs the resolved shell, a detached child is hidden, and an `env` merges case-insensitively. It is the identity elsewhere, so macOS and Linux behave as before. | DECIDED |
| W2  | The shell for `shell: true` and `shell.run` on Windows: `NOTRECODE_SHELL`, then Git for Windows' `bash.exe`, then `pwsh`, then Windows PowerShell, then `cmd.exe`. Never `System32\bash.exe` (WSL). | DECIDED |
| W3  | Signals Windows cannot deliver (`SIGUSR2`, `SIGHUP`) travel through a per-user mailbox directory in the Host adapter, so `notre serve`'s takeover keeps its shape; `SIGTERM`/`SIGKILL` stay `TerminateProcess`, and a group signal is `taskkill /T /F`. | DECIDED |
| W4  | A detached child whose output goes to a log file is started by `Host.spawnDetached` with the file as its stdio, on every platform: no `/bin/sh -c 'exec … >>log'`, the pid is the child's own. | DECIDED |
| W5  | `HOME` and `TMPDIR` are set from `USERPROFILE` and `TEMP` at the CLI entry on Windows when absent, so the ~60 readers of `HOME` need no branch. | DECIDED |
| W6  | A checkout holds LF on every platform (`.gitattributes` `* text=auto eol=lf`). | DECIDED |
| W7  | `notre serve install` on Windows registers a per-user Task Scheduler task at logon (no admin). | OPEN |
| W8  | Release binaries for `windows-x64` and an `install.ps1` that installs natively; the WSL script stays for people who want Linux. | OPEN |
| W9  | An OS sandbox for `shell.run` on Windows (AppContainer / restricted token). | DEFERRED |
| W10 | Windows Credential Manager secret store. | DEFERRED |

## Progress

| Chunk | What | State |
| ----- | ---- | ----- |
| 1 | `.gitattributes`, entry environment (W5, W6) | in progress |
| 2 | Host: Windows signals, tree kill, `spawnDetached` (W3, W4) | |
| 3 | Spawner decorator and shell resolution (W1, W2), wired at every entry | |
| 4 | `findOnPath` with `PATHEXT`; daemon attach and serve takeover through `spawnDetached` | |
| 5 | Processes supervisor pty, editors, `shell.run` on the resolved shell | |
| 6 | Unit suite on Windows: triage what fails for a product reason | |
| 7 | Windows binary build, `install.ps1`, `serve install` (W7, W8) | |

Resume here: chunk 1.
