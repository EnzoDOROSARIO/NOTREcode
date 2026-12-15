# notre cli-v0.1.0

Window: from cli-v0.0.3 (2026-12-05) to main on 2026-12-13.

## What changed

The product has a new name: maocode is now NOTREcode, and the `mao` command is now `notre`. Beyond the rename, this
week made agents you run through Claude Code, Codex and OpenCode easier to follow and to answer: their subagents show
under each turn, their questions reach the inbox with one-click answers, and turns no longer get stuck on Working.
Threads from every machine you paired now sit in one list, and you can open and drive them from this web UI.
Restarting or updating the server no longer cuts a Claude Code turn that is running, and the everyday commands answer
faster.

### Renamed: `mao` is now `notre`

- The command is `notre`; the installer puts `notre` in `~/.local/bin`. Everything you see and export says NOTREcode,
  and exported packs, profiles and threads carry `notrecode` format ids.
- Your installation lives in `~/.notrecode` instead of `~/.maocode`. Project configuration lives in `.notrecode/`.
- Environment variables are `NOTRECODE_*` (for example `NOTRECODE_HOME`) instead of `MAOCODE_*`; shell integrations use
  `NOTRE_*` variables.

**Coming from 0.0.3:**

1. Re-run the installer (the one-line `curl … | sh` in the README) to get `notre`. It installs `notre` next to the old
   `mao` binary and does not remove `mao`; delete it once you have moved over.
2. Stop any running `mao serve`, including a service set up with `mao serve install`.
3. Move the installation yourself: `mv ~/.maocode ~/.notrecode`. `notre` does not read `~/.maocode` and does not move
   it for you.
4. Rename `MAOCODE_HOME` and `MAOCODE_PROJECT` to `NOTRECODE_HOME` and `NOTRECODE_PROJECT` in your shell and services.
5. Rename a project's `.maocode/` folder to `.notrecode/`.
6. Reinstall the background service with `notre serve install --now`.

### CLI

- `notre serve install --now` works on a machine where NOTREcode never ran: it creates the home before starting the
  service.
- Run `notre serve` after an update: it takes the old server over without interrupting a turn and prints the version
  change. A Claude Code turn running on a warm session keeps going across the takeover, and Ctrl-C on `notre serve`
  leaves warm sessions working for the next server. `notre serve --restart` restarts a stuck server, and a restart
  whose new server crashes leaves the old one serving.
- `notre serve stop` is gone: Ctrl-C (or SIGTERM) stops the server after its turns, and `notre processes shutdown`
  stops the background processes it leaves for the next server.
- `notre serve --hot` shows a plugin or web UI edit live, without restarting the server or losing the page's state.
- Commands start faster: read commands load only the plugins their answer needs, `notre config set` is about as fast as
  `config get`, and every command reuses Node's compile cache.
- `notre doctor` and `notre harness versions` reuse the CLI versions an earlier run read until a binary changes
  (about 2 s down to under 1 s here); `notre tools` prints a compact, paged list of tool ids and
  `notre tools describe <id>` keeps the full schema; `notre workstream board` and `notre workstream history` read the
  repository once per landing instead of on every call.
- `notre config set web.theme.mode dark` sets one field of an object setting; a mistyped field suggests the real ones.
- A Claude Code or Codex turn whose CLI exits before printing its answer fails with a retry hint instead of completing
  with no answer.
- In the REPL, answer an approval with `y`, `n` or `a` (allow for this thread); `/stop` cancels the running turn, and an
  approval given from another terminal or the web lets the turn print its answer.
- `notre chat` on a pipe waits while you approve a Claude Code call elsewhere; a second terminal on the same project
  answers instead of hanging.
- `notre inbox` lists, reads and marks rows read; a plugin can declare one-letter aliases such as `notre i`.
- Commands of a plugin you turned off answer at once with how to turn it on.
- `notre models list` and `notre accounts models` list Claude Code and Codex models; `notre models routes` says which
  model and account a call would try and which it skips.
- `notre accounts merge-homes` folds accounts that share one CLI home; `notre doctor` points at it when it applies.
- `notre doctor` says when Claude Code is newer or older than the version NOTREcode was checked against.

### Claude Code, Codex and OpenCode

- Subagents started by Claude Code, Codex or OpenCode show under the turn that started them, with their steps and
  answers, nested as deep as the delegations go.
- A Codex approval shows the exact command and folder, or which file a patch changes and by how many lines; Allow for
  this thread stops the asks for that tool and survives a restart.
- Stop on a Codex turn ends the running command and the turn at once.
- A message sent just as the agent finishes is answered, and a turn that goes quiet on another machine says so instead
  of showing Working forever.
- Picking a Claude model runs it on Claude Code even when Codex is the default agent; a mismatch is refused with the
  command that works.
- A role picked for a thread keeps its instructions on Claude Code and Codex.

### Web

- Threads from every machine you paired appear in your list, grouped by machine if you like; open one to follow it live
  and send, run or steer it from here. An offline machine's threads stay listed.
- When an agent asks a question, every screen says it waits on you: answer from its card, from the inbox, or by typing
  in the composer, which turns into Answer.
- The Questions panel groups what needs you, says who asked and how long ago, and marks what is new since your visit.
- Pick the exact account and model a thread runs on from the composer, search the picker by account name, and set a
  model as the default for new threads.
- Paste or attach pictures while the agent works; they wait in the queue and go out with the next turn. A failed queued
  message shows why, with Retry.
- A Files panel opens a thread's workspace as a tree with a viewer and editor, Go to file (⌘P) and the thread's changes.
- Cmd+F finds text anywhere in a thread, older pages included.
- Settings › History lists every settings change with who made it, and Revert puts one back.
- Settings › Devices lists paired phones and laptops; name your own so it acts as you.
- Share invites people from the thread header in two clicks, with roles, links and Reset link.
- Save and switch named layouts (Ctrl+Alt+1…9); hide or maximize the bottom panel.
- A Usage page with Overview, Quota, Requests and Tools, and a Leftovers panel that says what each leftover copy holds
  and what to do with it.
- A dropped connection shows one Reconnecting bar over the last good screen; a page left open across an update shows
  one Reload bar.
- Corners are smaller and flatter, lists read as rows between thin lines, and themes can be previewed from the palette.

### Work and plugins

- The Workstreams panel shows every work item and ask by stage, what waits on you, and the landed changelog;
  `notre workstream board` and `/workstream` in the TUI do the same.
- Update now updates a jj checkout too and leaves one Restart server press.
- A plugin developed in its own folder reloads when any of its files changes, web views included, and a plugin from
  outside can serve its own panels, feeds and files.
- MCP servers can be switched off without being removed, sign in once with OAuth, and reconnect after a drop.
- A Discord bridge mirrors threads into Discord, starts turns from allowed posts, and approves with one click.

### TUI

- Markdown tables and nested lists draw the same in the terminal as on the web.
- An agent's question offers Answer and Skip instead of Approve and Reject.

### Runs

- A run whose process died fails with the command to run it again instead of staying running forever.
- Restarting the server hands a running built-in agent turn to the new server after its current step.
- Pressing a confirm button twice no longer sends, approves or invites twice.

## Technical notes

- The installation home, the project folder, the environment variables and exported format ids were renamed with no
  compatibility alias and no automatic move.
- The background service is named `notrecode-serve.service` on Linux and `com.notrecode.serve` on macOS, and pins
  `NOTRECODE_HOME`.
- New setting `server.probationMs`: how long a restarted server watches its replacement before trusting it.
- OS notifications come from one plugin, which also routes run approvals, failures and mentions to the desktop.
