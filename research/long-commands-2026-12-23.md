# When should a command an agent runs stop holding its turn? (2026-12-23)

Owner, 2026-12-23: an agent ran a merge for over an hour in the foreground, the owner's messages stayed unread and
nothing on screen said why. "how do we fix this? megacook this. should we move long running blocking commands to
background jobs after a while?"

Answers and prompts, verbatim: `.tmp/megacook/2026-12-23/long-commands/` (not versioned).

## How others do it

| Product           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Source                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code       | A foreground command past its timeout moves to the background with a task id and the output so far; its end is announced. `CLAUDE_CODE_AUTO_BACKGROUND_TIMEOUT_MS` moves it sooner, in the main conversation only. In an unattended session a background command is stopped after 30 min unless the default timeout is raised. A `cd` in a moved command does not carry over, and the result says so. "Send now" on a queued message moves the running command to the background. | [tools reference](https://code.claude.com/docs/en/tools-reference), [environment variables](https://code.claude.com/docs/en/env-vars), [interactive mode](https://code.claude.com/docs/en/interactive-mode) |
| Codex CLI         | A command yields after 10 s by default (30 s at most) with a session id; the model polls it, which users report as costly in tokens. Secondary sources, not read in its code.                                                                                                                                                                                                                                                                                                     | [#13733](https://github.com/openai/codex/issues/13733), [#38495](https://github.com/openai/codex/issues/38495), [DeepWiki](https://deepwiki.com/openai/codex/5.2-command-execution-pipeline)                |
| Cursor            | A manual "Move to background" button on the running command. The reports are from 2025; what it does today is unknown.                                                                                                                                                                                                                                                                                                                                                            | [forum](https://forum.cursor.com/t/chat-execution-issues-with-long-running-terminal-commands/123430)                                                                                                        |
| Warp              | A prompt sent while the agent's command runs waits for its end by default; `long_running_command_submission_mode: send_immediately` steers at once. Interactive programs run in a real terminal the agent and the person share.                                                                                                                                                                                                                                                   | [prompt queueing](https://docs.warp.dev/agents/local-agents/interacting-with-agents/prompt-queueing/), [full terminal use](https://docs.warp.dev/agent-platform/capabilities/full-terminal-use)             |
| tmux, CI services | The process belongs to a server, not to who looks at it: detach and attach, and a job shows its name, elapsed time, log and Cancel.                                                                                                                                                                                                                                                                                                                                               | _unverified_: from memory                                                                                                                                                                                   |

## The council

GPT 6.3 Astra (Codex), two rounds: the neutral question, then the design. The GitHub Copilot seat did not run (its
sign-in was not available to this session), so this is one outside opinion, not a council.

- Agrees: a command's life is separate from the turn's, no polling by the model, no restart, one wake at the end.
- Scored the design 5/10 as sent (60 s, message release later) and 9/10 with a message that releases the wait at once.
- 60 s only with that release, 10 s without it: each move costs one more model call on a large prompt.
- A deadline that kills and a wait that ends are two settings, not one.
- Its test: start a two-hour command whose result gates the next step, send "Change of plan" at second two; the agent
  answers within 5 s, the process lives, and exactly one end is reported.

## Decision

1. **30 s** (`agent-runtimes.claudeDetachAfterMs`, 0 off): the longest a message waits until a message can release the
   command itself. Then 60 s is worth measuring. No duration distribution of our commands was measured.
2. **Claude Code moves the command itself**, by its own setting. We start nothing twice and keep no shell of our own in
   front of it.
3. **4 h** for a moved command, on Claude Code's side and on ours, which stopped both at 30 min.
4. **What does not detach**: a terminal's interactive programs, a person's own commands, a program whose next step reads the result, and
   a check whose verdict is the exit code.
5. **Codex** is left as it is. Antigravity, Copilot, OpenCode, Pi and Vibe: read on 2026-12-24, below.

## Next

The remaining parts are items of [runtime hardening](../plans/work/runtime-hardening.md).

## One real Claude Code turn (2026-12-24)

Claude Code 2.1.354 with Haiku 5.5, driven by NOTREcode on a scratch home. Two foreground commands, `perl` sleeping 45 s
and then 60 s, and one message from a person during the second.

| Time (UTC)   | What the CLI wrote                                                                     |
| ------------ | -------------------------------------------------------------------------------------- |
| 01:17:51.446 | The first command moves after 30 s: "Command was moved to the background"              |
| 01:17:53.934 | The person's message is `queued` behind the second command                             |
| 01:17:55.935 | The second command moves on our `background_tasks` request, 2.0 s later                |
| 01:17:56.781 | The message is `started`                                                               |
| 01:17:58.701 | Answered, 4.8 s after it was sent, in the same turn, with no interrupt                 |
| 01:18:06.495 | The first command ends with exit code 0, one notice; its wake run posted to the thread |
| 01:18:52.823 | The second command ends with exit code 0, one notice                                   |

- The CLI answers `background_tasks` with `success`, yet `system/init` does not list `background_tasks_moves_bash_v1`: that
  capability cannot be used to tell whether a CLI knows the request. What tells it is the error a CLI gives to a request it
  does not know, `Unsupported control request subtype: …`; the thread then says that the CLI is too old.
- The moved call's result says "manually backgrounded by user".
- Not seen: the thread's message for the second end (the check stopped as it arrived), and a command past 30 minutes.

## The other CLIs (2026-12-24)

Read in their code, bundles and issue trackers. No turn was run, so nothing here is measured. NOTREcode starts one
process per turn for each of them and gives it no input after the prompt: a message sent during a turn waits for the
turn's end, whatever the command does, and "Send now" can only answer that.

| CLI               | Does a long command hold the turn?                                                                                                                                                                                                                                                               | Read in                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi 1.10.0         | **Yes, without end.** The tool's own words: "Timeout in seconds (optional, no default timeout)". No background run was found. A steer in its RPC mode waits for the running tools too.                                                                                                           | its bundle and `CHANGELOG.md`                                                                                                                                        |
| OpenCode          | **For 2 minutes.** Then the command moves to the background by itself and its end is announced. `POST /api/session/:id/background` moves it sooner. `opencode run` stays open until the background work of its prompt ends, so the thread still counts as running.                               | source 2.4.5 (`core/src/tool/plugin/shell.ts`, `cli/src/run/noninteractive.ts`); 2.6.6 is installed                                                                  |
| Antigravity 1.6.1 | **At most 10 s for the agent, possibly without end for the process.** The command moves to the background, but `--print` can then wait forever for it, and 1.2.6 stopped it when the turn ended.                                                                                                 | reports by users: [#2541](https://github.com/google-antigravity/antigravity-cli/issues/2541) (open), [kaoiro #377](https://github.com/sakuraiyuta/kaoiro/issues/377) |
| Copilot 1.0.129   | **Unknown for `-p`.** The agent chooses to wait or not. A real turn on 2026-12-24 measured nothing: without full access Copilot refused the command, as nobody could approve it. In its ACP mode a command left running keeps the prompt open unless it was started detached.                    | [#5293](https://github.com/github/copilot-cli/issues/5293), confirmed by its maintainer on 1.0.106 (closed); the bundle is compressed and was not read               |
| Vibe 3.2.7        | **For 5 minutes at most.** Seen in a real turn on 2026-12-24 (run `b358f318`): a command of 6 minutes held the turn, was stopped at 300 s, and the agent was told so and pointed to `tools.process.start`, Vibe's own background processes. A command gets 120 s unless the agent asks for more. | that turn; `mistralai_vibe_local_harness/vibe/_shell_tools.py`, `_sandbox_helper.py`                                                                                 |

What follows:

- Pi is the one where the first incident can repeat as it was: one command, no limit.
- OpenCode has the request we need, but `run --standalone` keeps its server to itself. Since 2026-12-24 NOTREcode starts
  that server itself (`opencode serve --stdio`) and `run --server` beside it, which also lets a message in during a turn.
- For Antigravity, look at the process and not at the agent: a turn that has answered can stay open for hours.

### Antigravity: what its two reports say (read 2026-12-24, no turn run)

From [#2541](https://github.com/google-antigravity/antigravity-cli/issues/2541) (open; 1.5.30 on Linux, confirmed on 1.6.1 on macOS) and [kaoiro #377](https://github.com/sakuraiyuta/kaoiro/issues/377) (measured on 1.2.7):

- A command runs in the foreground for at most 10 s; the CLI clamps a longer wait. Then it goes on in the background and the agent works on.
- From that command on, `stream-json` prints nothing: the later steps, the answer and the `result` line are held back until the command ends. So the page keeps showing that command as running, and there is no `result` line to end the turn on.
- On stderr it says `root agent idle; waiting for 1 background task(s) to finish` once the agent is done. The keeper handed stderr over only when the CLI exits, so a running turn did not see it.
- Stopping the stuck command (not `agy`) released all 34 held steps and ended the turn within a second (1.6.1). On 1.5.30 the turn also hung when the command had already ended: there is nothing to stop then.

Built on that (`a6g3tn9x`), tested against a stand-in only, since `agy` is not installed here:

1. The keeper passes that stderr line on while the CLI runs, and the thread names the wait and its time.
2. After `agent-runtimes.antigravityWaitMs` (30 min) from that line on, never from the start of the turn, the keeper stops the command's process group and the answer comes out. A command in `agy`'s own group cannot be told from `agy` and is left to step 3.
3. If `agy` prints nothing for 30 s after that, the turn stops with that reason and the way to go on in the same conversation.

`agy --print-timeout` is not used: it limits the whole turn, long honest ones included.
