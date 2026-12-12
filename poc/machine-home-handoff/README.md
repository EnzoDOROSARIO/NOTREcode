# poc/machine-home-handoff — a powered-off home moves without split brain

Proof of concept for H15: **one installation, moved between two machines, with one authority at a time**. Not product code,
not a fleet-worker feature and not a federation rewrite. The test is the deliverable:
[test/home-fence.system.test.ts](test/home-fence.system.test.ts) boots three real processes and drives them over loopback
HTTP, so the claims below are about two machines, not about two objects in one heap.

## What it proves

| #   | Claim                                                                                                                                                                                                                    | Where                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| 1   | A verified target **stays inert** while the source still holds the installation: it never opens its database, its ingress refuses every write, and the stable endpoint still points at the source.                       | `a verified target stays inert…`                  |
| 2   | After the commit, the **moved home resumes** both cursors, the pending approval (applied once), the staged scratch file, the referenced artifact, the ACLs and the worker session, and the stable endpoint points at it. | same test                                         |
| 3   | A source **booted again refuses**: it never opens its own copy, and the anchor says generation 2 is live elsewhere.                                                                                                      | same test                                         |
| 4   | **Abort before the authority commit** keeps the source as the installation and discards the staged copy; the endpoint never moved.                                                                                       | `aborting before the authority commit…`           |
| 5   | **Losing the anchor pauses both homes** — no home elects itself by timeout; when the anchor returns on the same file, the recorded holder resumes and the target is still refused.                                       | `an unreachable anchor pauses both homes…`        |
| 6   | A checkpoint **refuses an unenrolled destination**, and a restore refuses a home with **no pinned plan or key** — the installation key is never in a checkpoint.                                                         | `a checkpoint refuses an unenrolled destination…` |

## The four roles

`node poc/machine-home-handoff/main.ts <role> …`; every role prints the URL it bound once listening (`anchor: …`,
`home: …`), and a source home prints one more line when its boot settles (`home: open …` or `home: not open (…)`). Both
are signals the test waits on; nothing sleeps.

- **anchor** — the separately hosted authority. One row per installation in its own SQLite file: `generation`, `epoch`,
  `holder`, `route`. It answers `acquire` (CAS), `release` (CAS), `fence` (may this home write?) and `route` (what the
  stable endpoint points at). Because it is a third process with its own file, a partition between the two homes cannot
  make either one believe it is the installation.
- **home** — one copy of the installation. Its database (`data/notrecode.sqlite`) stands in for the real home: events and
  both cursors, threads, runs and approvals, placement, artifacts, ACLs, worker sessions, plugin pins. Every mutation
  asks the anchor first: **no cached lease, no TTL, no local timer** — an unreachable anchor answers
  `authority-unreachable` and the write is refused.
- **the driver** — the test, or a person: `park` → `checkpoint` → `restore` on the target → `release` on the source →
  `open` on the target.

## The seam it reuses, and the seam it adds

- **Consistent SQLite snapshot, verified restore.** The checkpoint is `VACUUM INTO` on the home's own connection — the
  seam `installation.backup` (`packages/runtime/src/backup.ts`) uses — so the snapshot is consistent while the home
  writes and no `-wal` is copied. The target stages it under `.handoff/staged` (mode 0700) and verifies every SHA-256 in
  `manifest.json` before anything opens; a restored database also drops `-wal`/`-shm`, which would be replayed onto it.
- **The authority fence is the new part.** Outside production: `generation` + `epoch` + `holder` in a separately hosted
  CAS record. A release moves the generation forward exactly once, the target claims `generation + 1`, and the epoch
  fences the old home at the authority rather than at its own disk.
- **One stable URL.** The anchor holds the route; the endpoint that clients use does not change when the holder does.
  Nothing self-certifies a new identity.
- **Keys out of band.** `identity/installation.key` is never in a checkpoint; a destination without it, or without the
  pinned plugin/runtime versions, is refused with the one next step.

## Run it

```sh
node poc/machine-home-handoff/main.ts anchor --state /tmp/hh/anchor.sqlite
node poc/machine-home-handoff/main.ts home --home /tmp/hh/a --installation inst --generation 1 \
  --instance a-home --anchor http://127.0.0.1:PORT --boot acquire
node poc/machine-home-handoff/main.ts home --home /tmp/hh/b --installation inst --generation 1 \
  --instance b-home --anchor http://127.0.0.1:PORT --boot inactive
pnpm exec vitest run --project system poc/machine-home-handoff/test/home-fence.system.test.ts
```

## Numbers (this Linux box, shared with other agents' suites, load average 20–50)

| Measurement                                                                                                | Value                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| one role boots from cold (`node` strips the TypeScript, then Effect, `node:sqlite`, the HTTP server)       | 1.3–1.9 s                                                                 |
| the four tests in the file                                                                                 | 6.3 s, 8.4 s, 10.7 s, 14.8 s; the move test 20.0 s with a source reboot   |
| consistent snapshot of a home holding 3 events, 1 run, 1 approval, 1 artifact, 1 staged file, 1 ACL, 1 pin | 100 KiB (102 400 B, `VACUUM INTO`)                                        |
| files copied beside that snapshot                                                                          | 2 (the artifact and the staged file), each verified by SHA-256 on restore |
| extra cost of the fence                                                                                    | one loopback HTTP round trip per mutation                                 |

The tests set a 60 s timeout each: three real processes, a shared box, and no clock assertions inside the tests — every
wait is a signal (a ready line, an exit code, an HTTP answer).

## Red, then green

With each home as its own authority — the obvious first build: the anchor records generations and answers `fence` with
`allowed: true` — the same test file fails, on the assertion that names the split brain:

```
× a verified target stays inert…: the target cannot open while the source still holds the installation:
  expected the refusal acquire-refused, got ok (ok)
× aborting before the authority commit…: the target may not open before the source releases:
  expected the refusal acquire-refused, got ok (ok)
× an unreachable anchor pauses both homes…: the target is still not the installation:
  expected the refusal acquire-refused, got ok (ok)
```

With the CAS record, the release gate and the per-write fence: `4 passed (4)`.

## Limits — this is a gate, not a promise of automatic failover

- **No automatic move.** The driver runs each phase; nothing watches for pressure and moves a home by itself.
- **An unreachable source is fenced, not verified clean.** The anchor refuses its writes; whether its processes are gone
  is a question for the reaper, and the PoC does not claim it.
- **A co-located home is still needed** in the first fleet release: this proves the relocation of a home that has been
  stopped, not that a fleet can run without one.
- **Scratch is declared, not discovered.** A file outside the declared roots is not in the checkpoint and does not block
  the move; in production a required root that is excluded must fail before the cutover.
- **Unplanned disk loss is out of scope.** Without an independent replica there is no checkpoint to restore; this PoC
  proves the planned path only.
- **Memory and open sockets do not move.** A run parked at a completed boundary resumes; a model stream in flight cannot.
- **The anchor is a single host.** Its own availability is the obvious next question (replicating the CAS record), and
  the PoC answers it by pausing both homes instead of guessing.
- **Not wired to a channel.** No `notre` command, no tool, no web panel: production relocation needs those adapters
  (golden rule 3) and a plan decision before any of this leaves `poc/`.
