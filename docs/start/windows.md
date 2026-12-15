# Windows

`notre` runs natively on Windows 10 and 11: the CLI, `notre serve` and its web UI, threads and agent turns through the
official CLIs, the shell tool, supervised processes and terminals. No WSL and no administrator are needed.

## Install

One line, in PowerShell (Windows PowerShell 5.1 or PowerShell 7):

<!-- doc-skip: needs Windows and downloads a release -->

```powershell
irm https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.ps1 | iex
```

The script is `deploy/install/install.ps1`. It downloads `notre-windows-x64.exe`, checks it against the release's
`SHA256SUMS` and refuses on a mismatch, installs it as `notre.exe` in `%LOCALAPPDATA%\Programs\notrecode\bin`, adds that
folder to your user `PATH` (it says so; `-NoPathUpdate` prints the command instead), then opens `notre setup --web`.
Re-running it is the update path: a running `notre.exe` is renamed aside, since Windows will not overwrite a program
that runs. Windows on Arm runs the x64 binary through the system's emulation.

Options, when the script is run as a script block: `-Dir <path>`, `-Version <version>`, `-BaseUrl <url>`, `-NoSetup`,
`-Setup`, `-NoPathUpdate`, `-Help`:

<!-- doc-skip: needs Windows and downloads a release -->

```powershell
& ([scriptblock]::Create((irm https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.ps1))) -NoSetup
```

## From a checkout

Node 24 (`.node-version` pins it; `winget install --id OpenJS.NodeJS --exact`, fnm or vite-plus), pnpm and Git for
Windows:

<!-- doc-skip: needs a Windows checkout and installs dependencies -->

```powershell
pnpm install
node apps/web/src/build.ts            # the web UI notre serve hands to a browser
node apps/cli/src/main.ts setup --web
```

`node apps/cli/build.ts --no-binaries` builds the Node bundle (`apps/cli/dist/notre.mjs`), and with Bun 1.4.5 on `PATH`
`node apps/cli/build.ts` also compiles `apps/cli/dist/notre-bun-bytecode.exe`.

## How Windows differs

1. **Shell commands run in Git Bash.** Agents and NOTREcode itself write commands for a POSIX shell, so `shell.run`, a
   supervised process (`notre processes start`), a trigger or a hook runs in the `bash.exe` of Git for Windows, found next
   to the `git.exe` on `PATH` or in its usual install folders, never WSL's `System32\bash.exe`. Without Git for Windows
   they run in PowerShell (`pwsh`, then Windows PowerShell), then `cmd.exe`, and the agent is told which. Set
   `NOTRECODE_SHELL` to the full path of another shell to choose it yourself.
2. **npm-installed CLIs work as they are.** `codex`, `pnpm` and every other npm CLI is a `.cmd` shim on Windows; NOTREcode
   starts Node on the script the shim names, so a multi-line prompt reaches the CLI whole. Claude Code's own installer
   gives `claude.exe`, which starts directly.
3. **`HOME` is your profile folder.** From `cmd.exe` or PowerShell, where `HOME` is unset, `notre` uses `USERPROFILE`
   (`C:\Users\<you>`), so the installation home is `C:\Users\<you>\.notrecode`, as under Git Bash.
4. **Secrets are protected by your profile folder's permissions.** The plain-file store
   (`.notrecode\secrets\store.json`) has no Unix mode on Windows; the folder's ACL already limits it to your account,
   administrators and SYSTEM. The Windows Credential Manager store is not built yet: `notre secrets backends` says so.
5. **Stopping a process stops its whole tree** (`taskkill /T`), since Windows has no process groups; the zero-downtime
   `notre serve --restart` hands the port over as on macOS and Linux.
6. **Not built yet on Windows**: `notre serve install` writes no service entry (it prints the Task Scheduler line that
   starts the server at each logon instead), and `shell.run`'s OS sandbox (`tools.sandbox`) has no Windows mechanism and
   refuses rather than running unconfined.

## Using WSL instead

To run `notre` inside Linux on a Windows machine, and reach it from a Mac over SSH, `deploy/install/windows.ps1` sets up
WSL 2, an Ubuntu distro and the OpenSSH server, then runs the Linux installer inside WSL. In an elevated PowerShell:

<!-- doc-skip: needs Windows, WSL and an elevated PowerShell, run on the target machine -->

```powershell
irm https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/windows.ps1 | iex
```

`-DryRun` prints every step with its exact command and changes nothing, on any machine; `-Key` takes the public key (or a
short code) the other machine connects with, and `-NoSshd` or `-NoNotrecode` skips a part. Re-running it is the repair
path. After it, `wsl -d Ubuntu -- ~/.local/bin/notre setup --web` opens the setup page served from inside WSL.
