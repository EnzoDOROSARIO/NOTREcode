# `test:remote`: the workspace a run sends, and what it sends it over

`pnpm run test:remote -- <system|acceptance> [file filters]` runs a heavy project on other machines. This directory is
that harness; [verification/README.md](../../verification/README.md#run-heavy-tests-on-a-remote-worker) is what a user
runs.

| File          | What it owns                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.ts`     | the run: inventory the workspace, enroll each configured worker, plan one shard per worker, stream every shard, merge one report, exit with the first failure                                      |
| `worker.ts`   | the worker list from `MAOCODE_TEST_REMOTE_WORKERS`, `MAOCODE_TEST_REMOTE_WORKER` + `MAOCODE_TEST_REMOTE_SSH`, or the untracked `.maocode/test-workers.json`; no machine is named in the repository |
| `shards.ts`   | the split (`--shard=i/n`), the line prefixer and the merged report shape                                                                                                                           |
| `runner.ts`   | one shard on one worker through `fleet.exec`, keeping the tail of each channel                                                                                                                     |
| `snapshot.ts` | a workspace's tracked files as one `ustar` archive, the payload a paired server receives instead of an SSH bootstrap                                                                               |
| `worker.sh`   | what runs on the worker: its `node_modules` cache keyed by lockfile, toolchain and manifests, then one vitest shard                                                                                |
| `test/`       | the unit tests for those pieces                                                                                                                                                                    |

## The snapshot packer

`packSnapshot` packs the paths the caller's inventory named (`jj file list`, `git ls-files`) and nothing else: it never
walks the directory, so an ignored `.env` or a `node_modules` tree cannot enter by accident. The deny-list
`plugins/fleet/src/snapshot.ts` applies to every fleet snapshot is applied here too — a caller that names `.env`,
`node_modules/…`, `.jj/…`, a key or a SQLite database by hand gets it in `skipped`, never in the archive.

The bytes are deterministic: paths sorted, mode and owner fixed, no mtime. The same workspace packs to the same archive,
and a test unpacks it with GNU `tar` rather than with its own reader. It refuses rather than guesses — a path outside the
root, a directory or link the inventory should not have named, a file that changed while the archive was written, or a
size over `maxBytes` / `maxFileBytes`.

Nothing submits that archive yet: `pnpm run test:remote --` takes no `--server`, and the SSH bootstrap above is the only
path a run has today. Sending a local snapshot to a paired server needs one operation on the server side (a fleet
operation that receives an archive and runs the shards from it) — it belongs in `plugins/fleet`, not here — so the
packer is the half that already landed. `VISION.md` 13.31 is the line that stays open for it.
