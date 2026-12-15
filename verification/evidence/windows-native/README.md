# Windows native evidence

Recorded 2026-12-15 on Windows 11 Enterprise (x64, build 26300, French locale), Node 24.11.1, Git for Windows 2.x,
no WSL, through `verification/src/scratch/main.ts` (scripted model, no tokens):

1. `smoke.txt`: `smoke` boots the dev entry, runs `notre status`, `threads new`, a `chat new` turn whose `shell_run` writes a
   file, a resumed `-p` turn and `threads list`, then tears down with no process left.
2. `cli.txt`: `up --project <dir> --turns <file>` then `notre -p "write hello.txt with the OS name"`: the scripted
   `shell_run` ran `echo "hello from $(uname -s) in $(pwd)" > hello.txt` in Git Bash, which wrote
   `hello from MINGW64_NT-10.0-26300 in /c/Users/…/project`.
3. `windows-thread-desktop.png`, `windows-thread-phone.png`: that thread in the web UI, desktop and 390 px phone
   (`shot --click "write hello.txt with the OS name" --expect "Ran it in Git Bash"`).

Refresh on a Windows machine: `node verification/src/scratch/main.ts up --project <dir> --turns <turns.json>`, then the
`notre` and `shot` commands above. The plan is [plans/work/windows-native.md](../../../plans/work/windows-native.md).
