# Launched-session Bash hook latency

A Claude Code or Codex session notrecode launches runs its PreToolUse and PostToolUse hook around every Bash call, so
the hook's own time is added to each command. This bench times the hook process from spawn to exit, for the shell
script `McpGatewayServers.for` builds and for the CLI hook it falls back to.

```sh
node apps/cli/src/main.ts serve --port 0      # with NOTRECODE_HOME=<scratch home>, in another shell
node verification/bench/shell-hook/main.ts --home <scratch home> [--runs 20] [--warmup 3] [--json]
```

It needs a running `notre serve` for that home (it reads the address and password in
`servers/served.json`). Each Pre sample runs `echo hi` (no spawn limit) as a fresh tool-use id; each Post sample has no marker, so the
script exits without a request, the case of every command that took no spawn slot.

## Numbers

Apple M4, Node 24.21.0, load average 5.7, a scratch serve of the installed `notre`, 2026-12-24. `sh` is bash and opens the
connection itself, with no `curl` and no `cat`.

| Hook                              | Median   | p95      | Min      | Max       |
| --------------------------------- | -------- | -------- | -------- | --------- |
| shell script, Pre                 | 14.2 ms  | 19.5 ms  | 13.4 ms  | 20.9 ms   |
| shell script, Post (no slot held) | 13.4 ms  | 15.2 ms  | 12.5 ms  | 16.2 ms   |
| CLI hook, Pre (fallback)          | 377.4 ms | 514 ms   | 365.2 ms | 540.7 ms  |
| CLI hook, Post (fallback)         | 446.3 ms | 906.3 ms | 349.6 ms | 1716.8 ms |

The bench runs the one-line form Codex gets, a shell that starts a shell; Claude Code starts the script itself. One trivial
command in a real Claude Code 2.1.354 session with a stub model, from the end of the model's message to the next request,
median of 9: 27.5 ms with no hook, 103.6 ms with the curl hook, 42.5 ms with this one.

### Sending the server's password instead of the owner token

x86-64 Linux with 12 cores, Node 24, load average 13, 2026-12-24: the hook before (`f959f65c`) and after, each against its own
scratch serve, one sample of each in turn, 400 pairs.

| Hook                              | Before | After  | After minus before, mean (95%) |
| --------------------------------- | ------ | ------ | ------------------------------ |
| shell script, Pre                 | 7.1 ms | 7.1 ms | 0.06 ± 0.15 ms                 |
| shell script, Post (no slot held) | 4.4 ms | 4.4 ms | -0.01 ± 0.08 ms                |

### Ten commands at once beside a slow or dead serve

Apple M1, 10 cores, load average 17 to 35, 2026-12-24, a scratch home, the CLI bundle of `9b290cf2`, one run of each case. The slow
serve is a stand-in that answers after 6 s. "Before" waited 5 s for the serve and then started the CLI for every command.

| Case                     | Script | CLIs started | At once | Peak memory | CPU    | Until the last answer |
| ------------------------ | ------ | ------------ | ------- | ----------- | ------ | --------------------- |
| serve answers after 6 s  | before | 10           | 10      | 2,186 MB    | 12.1 s | 8.0 s                 |
| serve answers after 6 s  | after  | 0            | 0       | 0           | 1.5 s  | 6.1 s                 |
| no serve                 | before | 10           | 10      | 2,200 MB    | 12.4 s | 4.2 s                 |
| no serve                 | after  | 10           | 2       | 446 MB      | 14.0 s | 8.6 s                 |
| serve answers right away | both   | 0            | 0       | 0           | 0.1 s  | 0.2 s                 |

CPU includes the `ps` calls that take the samples. Memory is the CLI processes only.

### Before: `curl`

Apple M4, Node 24.21.0, load average 3.2, a scratch serve from this workspace, 2026-12-18.

| Hook                              | Median   | p95       | Min      | Max       |
| --------------------------------- | -------- | --------- | -------- | --------- |
| shell script, Pre                 | 37.6 ms  | 38.7 ms   | 36.7 ms  | 40.8 ms   |
| shell script, Post (no slot held) | 15.8 ms  | 16.4 ms   | 15.3 ms  | 16.8 ms   |
| CLI hook, Pre (before)            | 499.9 ms | 1504.6 ms | 424.3 ms | 1693.1 ms |
| CLI hook, Post (before)           | 414.3 ms | 589.4 ms  | 402.6 ms | 601.4 ms  |

The serve answers the request itself in about 1–6 ms (`curl` to `/invoke/shell.guard`); the rest of that script's time
is the `sh`, `curl` and `find` processes. The CLI hook's time is the Node boot and the CLI bundle.
