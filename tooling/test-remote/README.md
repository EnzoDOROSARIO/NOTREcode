# `test:remote`: the workspace a run sends, and what it sends it over

`node --run test:remote -- <unit|system|acceptance> [--typecheck] [--changed] [--allow-local] [file filters]` runs a test
project (and the typecheck) on other machines. This directory is
that harness; [verification/README.md](../../verification/README.md#run-heavy-tests-on-a-remote-worker) is what a user
runs. With no worker answering, the run refuses and names the workers it tried and how to retry; nothing runs
on this machine without an explicit `--allow-local` (or `NOTRECODE_TEST_REMOTE_ALLOW_LOCAL=1`), and `preflight` never
does. A `system` run drives browsers and served processes, so allow it here only for a file you name. `node --run test:remote -- preflight` runs `node --run preflight` (every static landing check at once, each red step
named, the steps the lander regenerates reported apart) in the hosts' queue ([below](#a-run-that-outlives-its-caller)), and never on this machine.
Beside it runs the gate's test plan: the unit files `checks.select` picks since
`fork_point(@ | main@origin)` plus every tree guard (`tooling/preflight/stamp.ts`). When both are green it writes
`.notrecode/preflight/<merged tree>.json` (keyed by `@` merged onto main@origin), the stamp `notre landing enqueue` asks for (`LANDQ_PREFLIGHT_STAMP=0` skips that check:
the lead's bypass; see [the integration-queue README](../../plugins/integration-queue/README.md#the-fleet-queues-preflight-stamp)).
Both run on that merged tree, not on the workspace's own: a line that is green alone and red on today's main gets no stamp. Its
typecheck covers the packages the line can reach, as the landing gate's does.

| File           | What it owns                                                                                                                                                                                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.ts`      | the run: inventory the workspace, enroll each configured worker, queue the planned shards (and the typecheck job), stream every attempt, merge one report, write the partial state, exit with the first failure                                                                                                 |
| `bootstrap.ts` | the script ssh runs on a worker: it unpacks the fleet worker bundle, points the worker at the host's shared blob cache (`$XDG_CACHE_HOME/notrecode/test-remote/blobs`) and stops that worker when the sender's stdin closes                                                                                     |
| `route.ts`     | what a run asks for (`unit --changed` through `checks.select`, `--typecheck`, `--allow-local`), and where it runs when no worker answers: refuses by default naming the workers tried; the local opt-in runs anything but `preflight`                                                                           |
| `changed.ts`   | the unit files a change needs, for `unit --changed` and the preflight: what `checks.select` picked, or the landing gate's cut when the record cannot answer                                                                                                                                                     |
| `worker.ts`    | the worker list from the env vars, else workspace `.notrecode/test-workers.json`, else user `$NOTRECODE_HOME/test-workers.json`, and each worker's join timeout (60 s default, `joinTimeoutSeconds` in the file, `NOTRECODE_TEST_REMOTE_JOIN_TIMEOUT_SECONDS` overrides); no machine is named in the repository |
| `shards.ts`    | the split (`--shard=i/n`), the line prefixer and the merged report shape                                                                                                                                                                                                                                        |
| `plan.ts`      | `--shards auto` sizing (recorded durations, else file count; about 15 minutes of wall per shard) and the duration parser                                                                                                                                                                                        |
| `queue.ts`     | the shared shard work queue: workers' slots pull shards as they free up, a busy worker cools, a wall/host failure retries once on another worker                                                                                                                                                                |
| `state.ts`     | the baseline partial result (`total`, `missing`, `red`): only the missing shards resume next tick, and reds.txt waits for every shard's summary                                                                                                                                                                 |
| `runner.ts`    | one shard on one worker through `fleet.exec`, keeping the tail of each channel                                                                                                                                                                                                                                  |
| `snapshot.ts`  | a workspace's tracked files as one `ustar` archive, the payload a paired server receives instead of an SSH bootstrap                                                                                                                                                                                            |
| `worker.sh`    | what runs on the worker: its `node_modules` cache keyed by lockfile, toolchain and manifests, one scratch commit of the snapshot (so a test that reads the VCS has a repository), then one vitest shard (or the typecheck) in one of the host's slots, under its sleep inhibitor                                |
| `test/`        | the unit tests for those pieces                                                                                                                                                                                                                                                                                 |

## A run that outlives its caller

`unit`, `system` and `acceptance` with files, `unit --changed`, `typecheck` and `preflight` all run this way: the command submits, waits
until every run has ended and exits with the first red. If it is cut, the same command again joins the runs it left. More
than 50 unit files, or 12 system files (36 s each on average), become several runs, so none meets the time limit. A single
system file that needs over 10 minutes ends `Incomplete`. Only the nightly run on main still goes out as shards through `worker.sh`.

`submit unit <files>` answers with an id in seconds and the run stays on the hosts; `wait <id>` collects it, now or
later, from any workspace: exit 0 green, 1 red, 75 still running. `run` does both. An agent whose command is cut, or
whose session ends, loses nothing. `submit typecheck` does the same for the whole repository's typecheck.

- **No service to install.** `host.sh` travels with each call. A run is a folder under
  `$XDG_CACHE_HOME/notrecode/test-remote/detached/runs`; one `drain` process per host starts runs while there are any, and
  ends with the last. A run whose process died with the host goes back to the queue once.
- **Never "no free slot".** A busy host queues. Each start takes as many workers as measured idle CPU and free memory allow;
  next comes the owner (the workspace) with the fewest running workers, then the one served longest ago. A run that waited
  20 s on a host that never gets idle starts with one worker at low priority.
- **Only the difference travels**: a git pack from the newest commit the host has. Commits of this repository are sent, so
  name only hosts of your own. Files `snapshot.ts`'s rules deny are left out. A lane (a checkout with its packages) stays
  on the host, and installs again only when a manifest or the lockfile changed.
- **The same files on the same tree run once**: the id is their hash, so a second request joins the first, unless that one
  can give no whole answer (stopped, cut, failed to install, or a host lost its part): then it is replaced. `--fresh`
  repeats an ended run, and the line of a red verdict is that command for its red files. It replaces the earlier result.
- **A landing gate comes first.** While its lock is held, or a gate elsewhere has a shard here, a host starts one worker at most, or none when memory is short.
  Runs that had started before keep their workers.
- **The host stays awake** while its queue has work (`systemd-inhibit` or `caffeinate`; without either it runs anyway).
- **The sent commits are packed again** once there are more than 20 packs (`NOTRECODE_TEST_DETACHED_MAX_PACKS`) and nothing
  runs. `test:remote -- ls` says how big they are. Only the stub test has exercised this so far: it has not yet run on a real host.
- **Recordings come back as a patch.** `NOTRECODE_SCREENSHOTS` and `NOTRE_COMMAND_BUDGET` travel with a run, which then stays on
  one host and is never joined by a run without them. What it rewrote (ignored files aside) is applied to the workspace that
  waits, whether the tests were green or red. If a file changed there since, nothing is written: the patch is kept in
  `.notrecode/`, the exit code is 1 and the message names the command that merges it.
- A host a person paused in the fleet roster takes no new run; `wait` still collects what it already holds.
- A host needs `flock`; one without it is left out by name, with what to install.
- **Green is counted, not believed**: every requested file has to report its tests, over all hosts. A host that does not
  answer makes the verdict `Incomplete`.
- A run ends after 10 minutes (`NOTRECODE_TEST_DETACHED_CAP_SECONDS`), results go after 3 days
  (`NOTRECODE_TEST_DETACHED_KEEP_DAYS`), one wait lasts 240 s (`NOTRECODE_TEST_DETACHED_WAIT_SECONDS`), and nothing starts under 3 GB of free disk (`NOTRECODE_TEST_DETACHED_MIN_DISK_MB`).

`detached-main.ts` is the client, `detached.ts` the split over hosts and the verdict, `detached-reporter.ts` the line each
finished file writes.

### A narrowed run

`unit --changed` and the preflight take the files `checks.select` picks. It can only say "everything" when the change adds
or deletes a module, touches the toolchain, or when the workspace's own record knows few files, which is the usual case.
Then `changed.ts` makes the landing gate's cut (900 recorded seconds): the touched test files, a new one always, the tree
guards, the tests of a touched package and the tests that import a changed module by name. Unlike the gate it does not
fill the budget with files nothing connects to the change. **A test that reaches the change only through other modules, in
another package, is left to the unit run on main.** The verdict says so: `Green (narrowed)`, then a last line with the
files that ran, the files left and why. `wait <id>` prints that line too. The 40 changes landed before 2026-12-23 need 66
to 292 of 3,104 unit files this way. Above 600 files `--changed` refuses and says to name them; the preflight cuts to the
gate's budget instead.

## The snapshot has no history, so the worker commits it

`.git` and `.jj` are denied names in every fleet snapshot, and rightly so: a workspace's history carries refs, remotes and
whatever a `.git/config` holds. But a test that asks the VCS for the tree it runs in (`tooling/cache` reads `git ls-files`,
`git status` and `git rev-parse HEAD`; `apps/cli` completions asks for a key) then answered `fatal: not a git repository`
on the worker and went red only there — phantom reds every full run (2026-12-14).

So `worker.sh` makes one commit of exactly the files it was sent, as the run's own repository: no sender history, refs or
remotes travel with it, and `.git/info/exclude` names `node_modules` so the installed tree never enters the commit even
in a workspace whose `.gitignore` does not. The cost is one `git add` of the snapshot (22 s for 13.8k files on the
2026-12-14 host), paid once per shard. A machine without `git`, or a workspace that could not be committed, says so on
stderr and still runs the shard: the report carries the line, and only the VCS-reading tests are affected.

## Repeat syncs send only new content

`bootstrap.ts` gives the one-shot worker the host's shared content-addressed blob cache
(`$XDG_CACHE_HOME/notrecode/test-remote/blobs`, entries untouched for 14 days dropped at startup) instead of a fresh
cache under the run's temporary home. A later run's `Prepare` names only the hashes the host still lacks, so unchanged
files cost a manifest check and a local materialize instead of another transfer of the whole workspace. The worker writes
each new blob through a temporary neighbour and renames it into place, and does not prune a shared cache, so concurrent
runs on one host can reuse it safely.

## A shard's wall clock

By default a run plans one shard per worker **slot**; `--shards N` plans many small shards and `--shards auto` sizes
them to about 15 minutes of wall each from recorded durations (a Vitest results.json or `path<TAB>ms` lines), the file
count when none are recorded. Shards are pulled from one shared work queue as worker slots free up, so a busy host takes
fewer; `worker.sh` answers `[remote] busy` (exit 75) instead of waiting when `NOTRECODE_TEST_REMOTE_TRY_SLOT=1` and its
host has no free slot, or while its lander holds its landing lock (`/tmp/land-git.lock`, `NOTRECODE_TEST_REMOTE_LANDER_LOCK`
in tests): a gating host takes no run from anyone. Each shard's wall starts at the `[remote] started` line `worker.sh` writes once it holds its slot
lock, never when the run was queued: a shard that spent 31 minutes waiting behind another on its host used to spend its
whole wall waiting. A wall or host failure is retried once on another worker. With `--state <file>`, the run writes the
partial result (reds of finished shards, shards not run) and the next tick runs only the missing shards. The worker's
own kill is only a backstop an hour past that wall.

The `typecheck` job beside them is killed after 30 minutes; `system` and `acceptance` get 90 minutes, because they drive
real browsers, served processes and CLIs (2026-12-14: both `system` shards of the baseline run were killed at 30, then the
outer 60-minute `timeout` in `main-system.ts` killed the 60-minute retry one second before its shards' own wall, with both
still going after 59 minutes, so `main-system/reds.txt` was never written and every gate counted main's system reds as
new). One call that needs another wall sets `NOTRECODE_TEST_REMOTE_SHARD_TIMEOUT_SECONDS=<s>`; empty, zero or junk keeps
the project's default.

## Keeping the worker awake

A shard can outlast its worker's idle timer, and a machine that suspends mid-shard loses the run. So `worker.sh` runs the
shard under the sleep inhibitor the host already has: `systemd-inhibit --what=sleep:idle --why="notrecode test shard"` on
Linux, `caffeinate -i` on macOS. The hold is the shard's own process — no timer, no watched pid — so it ends when the
shard does, and the cancel that kills the shard's process group takes the inhibitor with it; nothing is ever hunted down
by name afterwards. A host with neither tool runs the shard directly, and so does a host whose `systemd-inhibit` refuses
the lock (polkit answers "Access denied" to an SSH login with no session, and a refused inhibitor exits without running
the shard, so `worker.sh` asks for the lock once first). The shard's stderr carries one `[remote]` line saying which
happened, so the merged report names it. The argv is built by `worker.ts` (shape copied from
`plugins/keep-awake`, not imported: tooling never loads a plugin) and read by `worker.sh` NUL-separated.

## The snapshot packer

`packSnapshot` packs the paths the caller's inventory named (`jj file list`, `git ls-files`) and nothing else: it never
walks the directory, so an ignored `.env` or a `node_modules` tree cannot enter by accident. The deny-list
`plugins/fleet/src/snapshot.ts` applies to every fleet snapshot is applied here too — a caller that names `.env`,
`node_modules/…`, `.jj/…`, a key or a SQLite database by hand gets it in `skipped`, never in the archive.

The bytes are deterministic: paths sorted, mode and owner fixed, no mtime. The same workspace packs to the same archive,
and a test unpacks it with GNU `tar` rather than with its own reader. It refuses rather than guesses — a path outside the
root, a directory or link the inventory should not have named, a file that changed while the archive was written, or a
size over `maxBytes` / `maxFileBytes`.

Nothing submits that archive yet: `node --run test:remote --` takes no `--server`, and the SSH bootstrap above is the only
path a run has today. Sending a local snapshot to a paired server needs one operation on the server side (a fleet
operation that receives an archive and runs the shards from it) — it belongs in `plugins/fleet`, not here — so the
packer is the half that already landed. `VISION.md` 13.31 is the line that stays open for it.
