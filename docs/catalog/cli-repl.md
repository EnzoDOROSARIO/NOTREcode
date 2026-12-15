---
readme: plugins/cli-repl/README.md
---

The terminal REPL: `notre`, `notre repl`, `notre -c` and `notre --resume [<id>]` open a durable thread on the terminal, stream each turn as it runs and take slash commands, `@` mentions and `!` shell commands. On by default.

## Use cases

1. **Work with an agent from a terminal**: `notre` opens the REPL on this project; each message starts a turn, its text streams as it runs, and `/steer` or `/now` corrects a turn that is going the wrong way.
2. **Pick up where you left off**: `notre -c` continues the latest thread of this project, `notre --resume` opens a picker of its recent threads, `notre --resume <id>` one thread by a unique prefix.
3. **Answer approvals without leaving the prompt**: a parked tool call shows its reason; `y`, `n` or `a` (approve for the rest of the thread) answers it, `/approve` and `/reject` do the same by name.
4. **Point the agent at files**: `@path` mentions attach a file's contents to the message, with Tab completion, and `!<command>` runs a shell command through `shell.run`.

## Key settings

1. The REPL has no settings of its own: its keys, history and slash table are the terminal's. `cli.defaultInterface` (`repl` or `tui`) decides what a bare `notre` opens.
