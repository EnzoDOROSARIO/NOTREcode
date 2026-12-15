# Dogfood K30: which command lists the server's threads (P18, S8)

**The operator's question.** "My threads live on the box that runs `notre serve`. Which command lists them — from that
box, and from my laptop?"

**The answer, measured.** `notre threads list` (`--json` for the encoded page). On the service host it takes no flag at
all: it is the same installation and the same `NOTRECODE_HOME`, so it reads the threads directly. On a paired machine the
same command takes `--server <name>`. `notre web login` is not part of this answer — it mints a one-use browser sign-in
link and never lists anything.

**Who ran it, where, with what.** The K30 executor, in worktree `imp-k2-30-dogfood-host-inventory` on
`Linux x86_64`, Node `v24.21.0` (the tree pins `24.11.1`), `notre 0.0.2` from source
(`node apps/cli/src/main.ts`). Two scratch homes per run: the server's home (the one `notre serve` boots with, an
ephemeral port taken from its ready line) and a distinct client home. Neither is `~/.notrecode`.

## The discovery path, as a person walks it

1. `notre threads new "<title>"` in the server's home, twice, for two named marker threads.
2. `notre threads list --json` **on the server, with the server's own home**: two rows, most recently updated first,
   each carrying `id`, `title`, `project`, `createdAt`, `updatedAt`, `archivedAt`, `forkedFrom`, `importedFrom`, and a
   page `next` that is `null`. This is the shape to compare everything else against.
3. `notre web login --json` on the same host: `{"link": "http://127.0.0.1:<port>/#login=<one-time code>", "qr": …,
   "expiresAt": …, "warnings": []}`. A sign-in link, not an inventory. (It answers
   `server_unreachable` with `Start it with notre serve …` when no server runs in that home — a dead end that names the
   next command.)
4. `notre servers add vps <url> --code <one-time code>` on the other machine: `paired vps · http://127.0.0.1:<port>`.
5. `notre threads list --server vps --json` there: **the same ids, in the same order**, and the server's own token is
   used, not this installation's first one.
6. `notre threads list --json` there **without** `--server`: this home's one thread. That is the mutation the comparison
   is built on — a bare `threads list` is not the server's list, and it never was.

Both shapes, verbatim with ids, paths and times scrubbed:
[`host-thread-inventory.txt`](host-thread-inventory.txt).

## A row is not a running turn

The thread list answers "which threads exist", and nothing else. Whether one of them is running right now is
`runs.list`:

- `notre runs --help` names the command: `list, l   Runs, most recently updated first, filtered by state, kind, thread or
  project.`
- `notre runs list --help` names the two flags that answer the question: `--thread string` and `--state choice`
  (`queued, running, waitingApproval, waiting, paused, completed, failed, cancelled, parked`). Use
  `--state running` (or `--state parked`) rather than reading rows.

Measured on a real run this session, in a real scratch home:

```text
$ notre -p "which command lists the threads the server holds?"
Listed with `notre threads list --json`; add `--server <name>` from a paired machine.
run 3f7b6860-8e40-4337-97e3-a22f0532918a: completed

$ notre runs list --thread 12418990-0913-494c-98d2-9c59f738e734 --json
[ { "runId": "3f7b6860-8e40-4337-97e3-a22f0532918a", "kind": "agent.turn", "threadId": "12418990-…",
    "state": "completed", … } ]

$ notre runs list --thread 12418990-0913-494c-98d2-9c59f738e734 --state running --json
[]
```

Two things that matter and cost a first-timer time: `notre -p` starts its **own** thread, so `runs list --thread
<the-thread-you-typed-in>` is empty and only the thread the run names has the run; and a thread with no run answers
`[]`, not an error, which is the honest answer but says nothing about why.

## The default archive filter

`threads.list` leaves archived threads out unless `includeArchived` is true; on the CLI that flag is `--all`. Measured:
after `notre threads archive <thread>`, `notre threads list` shows one row, `notre threads list --all` shows both, and the
same default travels over `--server` (the paired machine sees one row too). So visible rows ≠ all rows, exactly as
visible rows ≠ running turns.

## Verdict

**PROVEN, with two documentation gaps reported and unfixed here.** The command is `notre threads list` (add
`--server <name>` from a paired machine); the shapes agree; the archive default and the runs question are both
answerable from `--help` without guessing. Kept true by
[`apps/cli/test/host-thread-inventory.system.test.ts`](../test/host-thread-inventory.system.test.ts): red with the
named mutation (the paired query run without `--server`) at
`AssertionError: both shapes name the same server threads: expected [ Array(1) ] to deeply equal [ …(2) ]`, green after
reverting it.

## Findings, ranked (outside this order's Own: reported, not patched)

| #   | Finding                                                                                                                                                                                                                                                                                                                 | Red evidence                                                           | Cheapest fix                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `notre runs --help` sends the reader to a command that does not exist: "For runs `inspect`, enable tracing". `notre runs inspect --help` answers `error: Unknown subcommand "inspect" for "notre runs"`.                                                                                                                | The help line above, and the refusal.                                  | Say `notre traces` in the description (the tracing plugin's own hint already does), or drop the sentence.                                      |
| 2   | The quick start has no second-machine path. `docs/start/quick-start.md` §5 offers `notre pair` (needs a relay), `notre get-help` and `notre share`; `notre servers add <name> <url> --code <…>` + `--server` works with no relay and is named nowhere, though README promises the walkthrough covers "a second device". | `grep -n 'servers\|--server' docs/start/quick-start.md` finds nothing. | One step in §5: `notre web login` on the server, `notre servers add vps <url> --code <code>` on the laptop, `notre threads list --server vps`. |
| 3   | `threads list --help` lists `--remote`, `--remote-url` and `--server` one line each, and nothing says a pairing (`notre servers list`) is what filled in the token `--server` needs.                                                                                                                                    | The three flag lines in the recorded help.                             | Add `(see notre servers list)` to the `--server` flag description.                                                                             |

## What this does not prove

No provider tokens were spent: the turn above ran the scripted model (`NOTRECODE_SCRIPTED_MODEL`), so the run id and
its states are real and the model's autonomy is not exercised. This is fleet discovery evidence for one question on one
surface (CLI, two homes); it is not a remote-client implementation review, and no browser or TUI pass was made.
