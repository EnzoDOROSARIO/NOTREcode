# Remote edits: bringing a worker turn's files back (FD7 / RT1)

Status: DECIDED (2026-11-27). Owner: `plugins/fleet` (the return path and the apply) + `plugins/agent-runtimes` (the event
it decodes). Evidence: `plugins/agent-runtimes/test/remote.system.test.ts` — "a remote turn edits files in the worker
snapshot and the edits are visible in the local workspace", red before this change (`NOTES.md` never arrives).

## The gap

`fleet.exec` snapshots the thread's workspace, sends it to the worker, runs the CLI inside the materialized copy, and
streams only stdout/stderr/exit back. The copy is deleted with the run (`endRun`), so a turn's edits vanish. FD7 and RT1
in `plans/17-verification-debt.md` record the absence; the existing test (~L93-124) only proves output and cwd.

## Contract: the run returns a patch, the coordinator applies it

One word each for the four sides: the worker *reports*, `fleet.exec` *applies*, the caller *sees*, and nothing is
*overwritten* that changed underneath the turn.

1. **Base.** The snapshot taken before the run is the base: `Snapshot.manifest` maps path → sha256 at turn start.
   Nothing else is trusted as "the content the worker started from".
2. **Report (worker, after the program exits, before `StreamDone`).** Walk the run directory that still exists, skipping
   exactly what a snapshot never carries (`deniedFile`/`deniedDirectory` in `snapshot.ts`: VCS internals, `node_modules`,
   `.env*`, keys, SQLite). Hash every file and compare with the manifest:
   - new path, or a different hash → `{ path, content }`
   - in the manifest, gone now → `{ path, content: null }`
   Unchanged files are not sent. One `Changed` frame carries the list, capped at 200 files / 2 MiB, with `truncated:
   true` past the cap so the apply can say it was partial instead of silently dropping edits.
3. **Route (coordinator).** `Changed` joins `Output`/`StreamDone`/`Failed` as a stream frame of that request id, so
   ordering against the exit is the worker's, not the socket's.
4. **Apply (`fleet.exec`, in `snapshot.root`).** For each reported path, read the local file once and compare against the
   base hash — a three-way decision where base is the manifest hash, remote is the worker's content, local is the disk:

   | local vs base          | action                                                          |
   | ---------------------- | --------------------------------------------------------------- |
   | equal (untouched)      | write the worker's content, or delete when it sent `content: null` |
   | already equals remote  | nothing (the same edit on both sides is not a conflict)          |
   | differs from base      | **conflict**: leave the local file byte for byte as it is        |

   A path is resolved inside the root first (same guard as the worker's `resolveInside`) and refused otherwise; a write
   creates missing parent directories. The whole apply runs after the exit, so a cancelled turn returns nothing and
   leaves the worker's copy to be deleted with the run.
5. **See.** One `Applied { changed, conflicts, truncated }` event is emitted before `Exited`. `agent-runtimes` decodes it
   (its by-id copy of the union) and puts the conflicts in the run's reason line, so a person reads "N files updated, M
   conflicts left alone" and can open the files; `fleet.exec`'s own callers get the same event.

## Rules the implementation has to keep

- **Never overwrite a concurrent local edit.** A conflict is reported with its path, not merged and not retried. A merge
  needs a base *content* and a merge tool; that is a separate decision, deferred to `plans/31-deferred.md`.
- **No partial apply.** Conflicts skip the write, they never truncate: a refused path keeps the file that is there.
- **Materialize must stop hard-linking.** Today `worker.ts` links blobs into the run directory, so a CLI writing in
  place rewrites the content-addressed blob in the cache (a poisoned cache for the next run of that hash). Copying the
  file instead costs one write of bytes the worker already received.
- **Old workers stay safe.** A worker that never sends `Changed` applies nothing (the current behaviour); `Applied` is
  only emitted for a worker that reported. No new required capability, so no upgrade gate.
- **Lazy by default.** The return costs one walk and one hash per file of the snapshot, only for `fleet.exec` (a turn),
  never for `tests.run`/`fleet.run`. A turn that returns nothing pays one directory walk.
- **Opt out.** `fleet.exec { returnEdits: false }` skips the walk and the apply for a caller that wants the transcript
  only. Defaults on: an edit that does not come back is the bug this plan fixes.

## Non-goals

Remote branches/commits (the thread's VCS stays local), binary-size limits beyond the cap, and cross-machine conflict
merges. A worker's own git state is not returned; only the working copy a snapshot describes.

## Steps

1. Fixture + red test (**done**: `fake-cli.mjs` writes `NOTES.md` and appends to `README.md` when the prompt says
   `edit-me`; the red run fails on the missing `NOTES.md`).
2. `Changed`/`Applied` frames, the worker diff, the stream route, the three-way apply, the runtime's decode; the test
   above goes green with the same fixture (**done**: the turn's new and appended files arrive, the run records `edits`, the
   conflict case is in `plugins/fleet/test/apply-edits.test.ts`).
3. Follow-up, red first: a full remote turn whose local edit lands mid-turn (the same case
   `plugins/fleet/test/apply-edits.test.ts` proves at the apply), and `returnEdits: false` leaving the workspace untouched.
