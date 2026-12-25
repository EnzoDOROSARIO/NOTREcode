# What did this test file read?

**The last change to `record.py` was not rerun on Linux.** All results here come from its format 1. Format 2 also keeps files outside the checkout that
were looked up and not found, and listings of system folders. It passed three handmade logs. Run the checks below again before you build on it.

This is evidence only: nothing in the repository uses it.

Can we record everything a test file reads, completely, cheaply and without root, and skip the test when none of it
changed? Measured on 2026-12-25. Each statement is marked **proven** (a check here shows it), **measured** or **guessed**.

## Result

**On Linux, yes, with named limits: `strace`, one test file per Vitest start.** 33 planted changes gave 0 wrong skips (proven).
A recorded run takes 1.6 to 2 times as long (measured). On macOS we found no recorder that is complete without root.

| Recorder                                     | Missed of 22 changes                 | Reads straight through the kernel | Verdict                              |
| -------------------------------------------- | ------------------------------------ | --------------------------------- | ------------------------------------ |
| `strace --seccomp-bpf`                       | 0                                    | seen                              | use it, on Linux                     |
| `strace`, plain ptrace                       | 0                                    | seen                              | same record, slower                  |
| our wrapper, `tooling/vitest/trace-reads.ts` | 7, of which it flags 6 as incomplete | not seen                          | keep for tests that start no program |
| preloaded library, `probe.c`                 | 6, unflagged                         | not seen, and it cannot tell      | reject                               |

The seventh miss of our wrapper is the target of a link. The selector follows tracked links itself, so that one is no fault there.

## Advice

1. Record on Linux only, in a box without network, with one test file per Vitest start.
2. Recording child processes is worth a trial, for the test files that start git, node or bash: our wrapper calls those incomplete today. Let the
   recorded run replace the plain one on main. Its extra time is then at most about one plain run, earned back by the first run it saves (arithmetic).
   How often it saves one is not known, so compare its answers with real results before it may skip anything.
3. Skip only on a whole record of the same recorder version from the same machine. `record.py check` says `run` for
   anything missing, old, cut or unreadable.
4. Do not carry Linux records to the Mac (m1) yet. Nothing here tested that.

## Numbers

Median wall time of one whole Vitest start on cachyos (12 cores), one run at a time ([every run](results/timings.jsonl)). The host was not
quiet: load 6 to 11 from other work. Measured.

| Test file                   | Programs started | Plain  | Recorded | Factor | Repeats |
| --------------------------- | ---------------- | ------ | -------- | ------ | ------- |
| `jq-missing.test.ts`        | 7                | 2.0 s  | 3.7 s    | 1.9×   | 5 / 5   |
| the small example           | 5                | 2.2 s  | 4.2 s    | 1.9×   | 5 / 5   |
| `old-product-name.test.ts`  | 7                | 2.3 s  | 4.5 s    | 2.0×   | 5 / 5   |
| `tracked-links.test.ts`     | 8                | 2.4 s  | 4.3 s    | 1.8×   | 5 / 5   |
| `config-inputs.test.ts`     | 5                | 2.4 s  | 4.4 s    | 1.8×   | 5 / 5   |
| `lander-red-line.test.ts`   | 6                | 2.9 s  | 4.7 s    | 1.6×   | 5 / 5   |
| `panel-page.effect.test.ts` | 5                | 3.5 s  | 6.8 s    | 1.9×   | 5 / 5   |
| `bisect-culprit.test.ts`    | 405              | 6.5 s  | 12.8 s   | 2.0×   | 5 / 5   |
| `gate-cut.test.ts`          | 2822             | 30.5 s | 53.2 s   | 1.7×   | 3 / 2   |

- **Recording costs 1.6 to 2 times the plain run.** For most short files that is about 2 s.
- **One process per file costs nothing measurable** against worker threads when a single file runs. Not compared with the shared run of many files.
- **Not timed:** `lane-stack`, `render-parity-triggers` and `pack-repository`. The timings were stopped to free the host, and `gate-cut` has only
  3 plain and 2 recorded repeats.
- **Logs are large:** 5 to 8 MB for a short file, 155 MB for `gate-cut`. A record names about 330 to 2,240 files.

## What is proven

Vitest 5.1.2, Node 24.22.3, strace 7.3, checkout `fb76131f`, on cachyos (12 cores, Linux 6.18).

- **33 planted changes under Vitest, 0 wrong skips** ([list](results/33-changes-under-vitest.txt)). 31 broke their test and the
  record said `run` for all 31. The other two were harmless and also ran. They cover code, data, configuration, a new file in a
  listed folder, a missing file that appears, child and grandchild scripts, a Vite glob, and a new `tool.ts` beside `tool.js`.
- **It does not run everything.** Editing another test, adding a test elsewhere and editing a document each gave `skip`, in all 7 groups.
- **The strong check.** We ruined every checkout file the record does not name (about 17,800 to 19,700) and added a file to every folder it
  did not list. 12 of 13 real test files stayed green (for
  2 of them the check had ruined `record.py` too, so only the green test counts). `gate-cut.test.ts` went red. It works with deadlines, and the same
  case also failed once while recorded with nothing ruined, then passed 3 times. So it is not judged: a gap there is not ruled out.
- **One file failed in the box and was not examined:** `tooling/cache/test/main-context.test.ts`.
- **Damaged records run** ([list](results/damaged-records.txt)): lost, cut, empty or garbled logs, a killed recorder, a full disk, a
  half-written or older record.
- **Two test files in one worker cannot be told apart.** A value kept in the worker is read once, for whichever test comes first.
  `record.py` refuses such a run.
- **io_uring hides reads.** `strace` is told to refuse it, and Node falls back to calls it can see.

## What stays uncovered

- **A line taken out of the middle of a log is not noticed** (proven, by hand). The natural cause we know, a full disk, is noticed.
- **Time, chance and `/proc` are not recorded.** The box clears the environment, so a run outside it can differ.
- **Always run:** tests that read `.git`, reach the network, talk to a program outside the box or read elsewhere on the disk.
- **Folder listings before the first test worker are dropped**, because that is Vitest looking for tests (635 folders). A listing made by
  the configuration or a global setup is dropped with them.
- **`node_modules` is not recorded.** `pnpm-lock.yaml` and `patches` stand for it.
- **System programs are compared by size and time**, not by content.
- **The tree must stand still** between the run and `record.py make`, which hashes the files afterwards.
- **macOS.** The preloaded library has the same gap there: it logged nothing for `/bin/cat` (proven). A `sandbox-exec` profile that denies every
  path outside a known list did stop a grandchild and a direct kernel read (proven, one small example). It could check a list, not make one, and Apple
  calls the tool deprecated. `fs_usage` and `dtrace` need root (guessed, from their documentation).
- **The shared start is an input of every test:** 326 files, 285 of them `package.json`. Of 491 landed commits, 43 (9 %) touch it, and each would
  run everything (measured).

## The known selection faults

From the list of 2026-12-25. "Shown" has a planted change here, the rest is reasoning.

| Fault                                                              | With a record                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| a new folder matched by a glob                                     | picked, shown                                        |
| a changed `.sh` program                                            | picked, shown                                        |
| a `.ts` program named in one module and started in another         | picked, shown                                        |
| an operation added to a phase, called by two doctor tests          | picked if the test loads the changed module, guessed |
| five picked tests cut for time, or over the limit                  | not a recorder's fault, stays                        |
| tests picked by a name in a sentence, a moved string or a document | gone, guessed: a record does not guess names         |
| tests carrying modules an earlier test of the worker loaded        | gone with one file per start, guessed                |
| setup files that load a changed module                             | stays: every test does read them                     |

## Run it

On the Linux host, from a folder that holds this one as `poc/`:

```sh
python3 poc/sample.py poc/land-reads/test && mv poc/land-reads/test poc/test && gcc poc/native.c -o poc/test/native
bash poc/box.sh <checkout> $PWD/out python3 -u poc/land-reads/faults.py toy a b c d e g h2
bash poc/box.sh <checkout> $PWD/out python3 -u poc/land-reads/faults.py tamper
bash poc/box.sh <checkout> $PWD/out python3 -u poc/land-reads/faults.py scramble <test file>
bash poc/box.sh <checkout> $PWD/out python3 -u poc/land-reads/timing.py 5 threads,forks,strace <test files>
```

`box.sh` never writes to the checkout and refuses to start at 85 °C. `sandbox.sh`, `linux.sh` and `fault.py` made the
[22-change comparison](results/22-changes-per-method.txt) and read its raw logs from `.tmp/land-study/2026-12-25`.
