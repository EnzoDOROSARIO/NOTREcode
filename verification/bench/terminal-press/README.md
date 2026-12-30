# Run in terminal press

What one "Run in terminal" press (`terminal.run`) costs, split into its parts, on a scratch NOTREcode server started from
the built bundle. It never asserts on time.

The bench opens a scratch home and a scratch person folder (with a `.zshrc` that sets `PROMPT='bench%% '`), starts
`serve --port 0 --no-hot --json` on a free port, and drives it through one `@notrecode/sdk` client. For every round it
presses Run in terminal in six states, then closes the terminal it opened:

1. `running`: a supervisor of this build is already up (a helper terminal is kept open).
2. `stopped`: no supervisor runs (`processes.shutdown` first).
3. `other build`: an idle supervisor is up, its registration file edited to name another build.
4. `after an update`: an idle supervisor is up with its registration edited to name another build and the scratch home's
   `cache/node-compile` folder removed, so the new supervisor compiles its code cold. After the case the bench prints, per
   round, whether that folder existed before removal and whether it exists again after the press.
5. `button reached first`: no background process runs; the bench calls `processes.prepare` as the page does and, 300 ms
   after that call starts, presses Run in terminal without waiting for the prepare answer. The 300 ms stands for a hand
   moving to the button and opening the menu; the table's note says so.
6. `server started after an update`: an idle supervisor of another build is up, then a fresh scratch server starts on the
   same home. The bench measures `server ready → replaced` (the registration names a new pid of the current build that
   answers a ping) without any call from the page, then presses Run in terminal. This case runs at most 3 rounds, and its
   heading prints how many.

On a build where `processes.prepare` or `processes.replaceIdle` is unknown, the last two cases print `not in this build`
instead of failing.

Each press sends a unique key, `open: []`, and `printf 'BENCH-%s\n' RAN`; right after the answer it opens
`terminal.follow` and sends one `terminal.resize` of 100×30. It records, in epoch milliseconds of the same machine: the
press, the new supervisor's `startedAt` (only when its pid changed), the shell's `startedAt`, the answer, the first
`Output` with text, the `Waiting` event with `until: null`, and the moment the output first holds `BENCH-RAN`. The last
two cases also record when `processes.prepare` started, when the fresh server was ready, and when its supervisor was
replaced.

Once per round, away from a press, it also measures the median of five `terminal.list` calls (`list trip`, through the
supervisor), the median of five `runtime.info` calls (`page trip`, an in-memory read that asks no supervisor and touches
no files or processes), one prompt check (the `ps -A -o pid=,pgid=,tpgid=,tty=,comm=` and `sh -c 'stty -a < "$1"' sh
/dev/<tty>` pair against a helper terminal open at that moment, both together), one `node -e 0`, one `node <bundle>
--version`, and one login shell start (`zsh -l -i -c exit`, or bash when zsh is absent) in the scratch person folder. It
prints the load average at the start of each round, one table per case with a column per round and the median, a table of
the six single numbers, and last one `BENCH-JSON ` line with every raw timestamp.

## Run

Nothing is run against the live installation: the home, the person folder and the server belong to the run and are
removed with it.

```sh
node verification/bench/terminal-press/main.ts --rounds 5 [--label <text>] [--burners 0] [--bundle <path to notre.mjs>]
```

Without `--bundle` it builds one with `node apps/cli/build.ts --no-binaries --out-dir <scratch>`. `--burners N` keeps N
busy `node` processes running while the rounds measure. A press that does not finish in 60 s fails the bench and names
the missing step.

## Results

BEFORE: run `d616556f84642084`, m1, medians in ms.

| Case            | Part                          | Quiet |  Busy |
| --------------- | ----------------------------- | ----: | ----: |
| running         | press → shell started         |   127 |   130 |
| running         | shell started → answer        |    53 |    78 |
| running         | shell started → first output  |    99 |   320 |
| running         | first output → prompt seen    |   188 |   405 |
| running         | prompt seen → ran             |    50 |    57 |
| running         | press → ran                   |   465 |   907 |
| stopped         | press → supervisor up         |   121 |   249 |
| stopped         | supervisor up → shell started |   135 |   153 |
| stopped         | shell started → answer        |    55 |    64 |
| stopped         | shell started → first output  |   106 |   312 |
| stopped         | first output → prompt seen    |   182 |   354 |
| stopped         | prompt seen → ran             |    51 |    58 |
| stopped         | press → ran                   |   599 |  1221 |
| other build     | press → supervisor up         |   236 |   366 |
| other build     | supervisor up → shell started |    45 |    63 |
| other build     | shell started → answer        |    55 |    65 |
| other build     | shell started → first output  |   106 |   170 |
| other build     | first output → prompt seen    |   186 |   385 |
| other build     | prompt seen → ran             |    34 |    52 |
| other build     | press → ran                   |   615 |  1083 |
| after an update | press → supervisor up         |   270 |   441 |
| after an update | supervisor up → shell started |    47 |    71 |
| after an update | shell started → answer        |    59 |    89 |
| after an update | shell started → first output  |   103 |   174 |
| after an update | first output → prompt seen    |   198 |   546 |
| after an update | prompt seen → ran             |    35 |    54 |
| after an update | press → ran                   |   719 |  1432 |
| single numbers  | list trip                     |  50.1 |  55.6 |
| single numbers  | page trip                     |   0.7 |   1.8 |
| single numbers  | prompt check                  |  42.5 | 261.1 |
| single numbers  | node                          |  53.7 |  83.1 |
| single numbers  | bundle                        |  55.9 |  70.6 |
| single numbers  | shell files                   |  17.8 | 112.1 |

After on m1: not measured yet

#### Pair on a Linux test host, 2026-12-28 (not comparable with the m1 table)

Medians in ms over the 5 rounds of each run. Before is the bench revision (`rousoyry`), After is the tip (`msuqowsk`), same bench script. All four runs used `--fresh`, one at a time, on that host alone. Run ids: Before 1 `5d3684c0d6f974e3`, After 1 `5d60076570989402`, Before 2 `5d3684c0d6f974e3`, After 2 `5d60076570989402`. A `--fresh` repeat on the same tree keeps its run id, so each side shows one id for two separate measurements; each pair of runs is a separate execution with its own log, queue wait and load (`.tmp/run-in-terminal/2026-12-27/pair-1-before.log`, `pair-2-after.log`, `pair-3-before.log`, `pair-4-after.log`). Host load, 1-minute average when each run ended: Before 1 14.70, After 1 6.52, Before 2 9.24, After 2 8.12.

##### Press to ran

| Case                                 | State | Before 1 | Before 2 | After 1 | After 2 |
| ------------------------------------ | ----- | -------: | -------: | ------: | ------: |
| running                              | quiet |      494 |      445 |     301 |     322 |
| running                              | busy  |      677 |      735 |     828 |     656 |
| stopped                              | quiet |      711 |      628 |     523 |     495 |
| stopped                              | busy  |     1144 |     1262 |     998 |     959 |
| other build                          | quiet |      683 |      649 |     562 |     538 |
| other build                          | busy  |     1057 |     1121 |     920 |     935 |
| after an update                      | quiet |      708 |      732 |     635 |     569 |
| after an update                      | busy  |     1352 |     1356 |    1264 |     945 |
| button reached first (new)           | quiet |        — |        — |     337 |     346 |
| button reached first (new)           | busy  |        — |        — |     793 |     549 |
| server started after an update (new) | quiet |        — |        — |     315 |     321 |
| server started after an update (new) | busy  |        — |        — |    1043 |     562 |

##### First output to prompt seen

| Case            | State | Before 1 | Before 2 | After 1 | After 2 |
| --------------- | ----- | -------: | -------: | ------: | ------: |
| running         | quiet |      178 |      164 |      51 |      50 |
| running         | busy  |      233 |      234 |     119 |     100 |
| stopped         | quiet |      174 |      160 |      55 |      51 |
| stopped         | busy  |      195 |      190 |     110 |      93 |
| other build     | quiet |      173 |      166 |      48 |      55 |
| other build     | busy  |      236 |      258 |      55 |      89 |
| after an update | quiet |      176 |      158 |      51 |      49 |
| after an update | busy  |      260 |      282 |      64 |      87 |

##### Press to supervisor up

| Case            | State | Before 1 | Before 2 | After 1 | After 2 |
| --------------- | ----- | -------: | -------: | ------: | ------: |
| running         | quiet |        — |        — |       — |       — |
| running         | busy  |        — |        — |       — |       — |
| stopped         | quiet |      202 |      156 |     156 |     144 |
| stopped         | busy  |      347 |      438 |     356 |     291 |
| other build     | quiet |      310 |      277 |     286 |     280 |
| other build     | busy  |      504 |      574 |     512 |     521 |
| after an update | quiet |      333 |      339 |     342 |     319 |
| after an update | busy  |      767 |      668 |     719 |     545 |

`running` has no supervisor step, so its cells are empty.

##### Server ready → replaced (after an update only)

| Case                           | State | After 1 | After 2 |
| ------------------------------ | ----- | ------: | ------: |
| server started after an update | quiet |     287 |     245 |
| server started after an update | busy  |     529 |     479 |

Measured by the bench from the server's own events (`serverReady` to `replaced`); no page call was involved. That case ran on 3 of the 5 rounds in both After runs, so these medians are over 3 values.

Where the change does not show, or the two runs of one side differ more than the change:

- Busy press to ran, running: no gain. After 1 (828) is above Before 1 (677), and the two After runs differ by 172 ms.
- Busy press to ran, after an update: the two After runs differ by 319 ms (1264 and 945), more than the change between the sides.
- Press to supervisor up, other build: no gain (quiet 310/277 against 286/280; busy 504/574 against 512/521).
- Press to supervisor up, busy after an update: the two After runs differ by 174 ms (719 and 545), more than the change.
- Button reached first: its supervisor was already up before the press, so the press to supervisor up part is not measured there and is left out of the table.
