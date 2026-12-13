# Dogfood I29: an agent scripts an orientation from `notre guide --json`

**The operator's question.** "First hour in this repo: what do I read, what is a plugin, and which command runs each
step? Give me one script I can paste." The answer is the one an agent should reach on its own, from the CLI, with no
source reading: `notre guide --json` names the chapter, `notre guide <chapter> --json` is `{ chapter, text }`, and
`notre guide commands [group] --json` is the command table as data.

**Who ran it, where, with what.** The I29 executor, worktree `gq92-29-dogfood-guide-membership` on
`Linux 6.18.58.1-microsoft-standard-WSL2 x86_64`, Node `v24.22.3` (the tree pins `24.11.1`), `notre 0.0.2` from source
(`node apps/cli/src/main.ts`). One scratch root, `/tmp/i29-dogfood`, holding the home and the project; never
`~/.notrecode`, no account, no credential. The scripted model (`NOTRECODE_SCRIPTED_MODEL`) drove the turn, so the tool
plumbing is real and no provider token was spent. Thread and run of that turn:
`c961b7a5-781d-4915-8727-52c084361a7b` / `2cd351f4-7961-4913-bf8d-eda9bb9fa381` (`state: completed`, 5 turns).

**What was broken.** `runGuide` looked the chapter up with `chapters[name]` on a plain object literal, so a name that
lives on `Object.prototype` was a chapter: the command rendered a function, printed a `See also` line for a command
group that does not exist, and exited 0. An agent probing a name against the list it just read gets a success with a
body that carries no chapter text — the worst shape for a script that branches on the envelope.

Before, on that scratch home (the one-line lookup reverted, everything else unchanged):

```text
$ notre guide toString
function toString() { [native code] }

See also: notre guide commands toString

$ notre guide toString --json
{
  "chapter": "toString"
}

$ notre guide constructor
function Object() { [native code] }

See also: notre guide commands constructor
```

`exit=0` on all three, nothing on stderr, and the `--json` body is missing the `text` field the same command prints for
a real chapter. After the fix (`Object.hasOwn`):

```text
$ notre guide toString
error: no guide chapter named toString
hint: Chapters: commands, start, overview, profiles, threads, runs, agents, models, workspaces, plugins, ops, config, serve, page, fleet, federation, json, headless, repl, env, completions.
exit=4

$ notre guide toString --json
# stdout empty, stderr:
{"schemaVersion":1,"ok":false,"error":{"code":"not_found","message":"no guide chapter named toString","hint":"Chapters: commands, start, overview, profiles, threads, runs, agents, models, workspaces, plugins, ops, config, serve, page, fleet, federation, json, headless, repl, env, completions."}}
exit=4
```

`constructor` answers the same, byte for byte but for the name — and identically to `notre guide nope`, which is the
contract: a typo and an inherited key are one case. Kept true by
[`apps/cli/test/guide-chapter-membership.test.ts`](../test/guide-chapter-membership.test.ts): red on unchanged code at
`AssertionError: notre guide toString is not a chapter: expected +0 to equal 4`, green after the fix, with the controls
(`guide --json` → `overview` + text, `guide start --json` → `start`, `guide commands --json` → the row array) in the
second test.

## The agent's own run

One turn, `--yes`, four `shell.run` calls, all `is_error: false`:

```text
$ NOTRECODE_HOME=<scratch>/home NOTRECODE_PROJECT=<scratch>/project NOTRECODE_SCRIPTED_MODEL=orientation.json \
  notre -p "Script an orientation for a new contributor: which chapter to read first, what the plugin model is, \
  and one command per step. Use notre guide --json." --yes --output-format stream-json
{"type":"run","state":"completed", …}
{"type":"result","subtype":"success","is_error":false,"num_turns":5,"total_cost_usd":0, …}
```

The four tool calls, read back off the thread with `notre ops run messages.list` (each exited 0):

1. `$MAO_CLI guide --json` → `{"chapter":"overview","text":"First run? \`notre guide start\` walks install → setup → first
   turn → web UI → invite someone. … Chapters: start overview threads runs agents models workspaces plugins profiles ops
   config serve page fleet federation json headless repl env completions. Read one with \`notre guide <chapter>\`."}`
2. `$MAO_CLI guide plugins --json` → `{"chapter":"plugins","text":"Plugins contribute to operations (admit, prepare,
   around, impl, finalize, observe). …"}`
3. `$MAO_CLI guide commands --json | head -c 300` → the table's first row, `path: ""`, `summary: "On a terminal: the
   interactive REPL…"`, `target.operations: ["threads.create", …]`.
4. `$MAO_CLI guide toString --json; echo "exit=$?"` → `exit=4` on stdout, the `not_found` envelope on stderr.

So a scripted agent walks index → chapter → table → a name it invented, and every answer is data. Two things it needed
that the product does not hand it: the check in call 4 (`echo "exit=$?"`), because the exit status is not in the JSON;
and the pipe in call 3, because the table has no `--limit` and an agent must cut it itself.

## Findings, ranked (outside this order's Own: reported, not patched)

| #   | Finding                                                                                                                                                                                                                                                                                                                                      | Evidence                                                                                                                                  | Cheapest fix                                                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `--output-format stream-json` `tool_result` events carry `is_error` and no payload, so a supervisor process (or another agent) reading the stream cannot see what the agent's own shell command printed; the output exists only on the thread, reachable with `notre ops run messages.list`.                                                 | Every `tool_result` line of run `2cd351f4…` is `{"type":"tool_result","callId":"call-1","is_error":false}` with no `output` key.          | Add the shell tool's `stdout`/`stderr`/`exitCode` (already a Schema, `stdoutDropped` included) to the `tool_result` event.            |
| 2   | The chapter list has three spellings and no single source a reader can trust: the overview text separates names with spaces and omits `commands`, the `not_found` hint separates them with commas and starts with `commands`, and `notre __complete -- guide ""` prints one per line, `commands` first — that one comes from `chapterNames`. | The `guide --json` and `guide toString` outputs above, and `notre __complete -- guide ""` (22 lines, `commands` first).                   | Print the overview's list from `chapterNames` (it is already the true list), so the prose and the hint agree.                         |
| 3   | `notre guide --help` never names the chapters: `ARGUMENTS chapter string  A chapter, or \`commands\` for the command table.`A reader without a shell that tab-completes has to run`notre guide --json` first to learn the names, and the most useful one (`start`) is only named inside the overview's first sentence.                       | `notre guide --help`, quoted in full above.                                                                                               | One line in the command description: `Chapters: start, plugins, …` (the same `chapterNames` join).                                    |
| 4   | The command table's first row has `path: ""` (the root command); a consumer iterating `guide commands --json` must special-case the empty path or print `notre ` with a trailing space.                                                                                                                                                      | Tool call 3 above; also `notre guide commands` (human) prints its first line as `notre` with no path, which is fine, but the JSON is not. | Give the root row a name (`notre` or `<root>`) in the JSON, or document the empty path in the `--json:` line the table itself prints. |

## What this does not prove

No provider tokens were spent and the model's judgement is not exercised: the scripted model replays the four calls
this session found by hand, so the evidence is about the CLI's data shape, not about whether a real model picks the
right chapter. One surface (CLI), one host, one scratch home. No browser, TUI or `notre serve` pass was made, and the
report above reads the thread the turn wrote, not a second process watching the same run.
