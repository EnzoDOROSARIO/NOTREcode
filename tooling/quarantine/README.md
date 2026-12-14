# quarantine

A flaky test is quarantined, never deleted and never silently rerun. Two files decide it, and they answer two different
questions:

- `quarantine.json` — the list itself: one entry per test, with an owner, the day it started, a reason, the
  `plans/17-verification-debt.md` row that tracks the fix, and the test's `name` when only one test in the file is under
  suspicion.
- `main.ts` + `rules.ts` — whether every entry is still honest. An entry with no owner, no reason, no plan row, no test
  file in the tree, or older than 14 days fails the unit suite (`tooling/quarantine/test/quarantine.test.ts`), and
  `node --run test:quarantine` runs the quarantined files either way.

`vitest.config.ts` reads `quarantine.json`'s file list: a quarantined file leaves the project that collects it — `unit`
or `system` — and joins the `quarantine` project, which runs with the served-bundle home and the leak teardown and which
CI runs in a non-gating job.

Adding an entry needs a person, a reason and a plan row. `load-candidate.ts` is the one part that is allowed to say
_whether_ the evidence in front of you is enough; it never edits the list.

## The fields a waiver reads (F1)

A quarantine entry is what lets a _known_ failure stop refusing a correct line, so the fields a waiver reads are checked
here as well (`rules.ts`), and the decision that reads them is `plugins/integration-queue/src/flake-signature.ts`:

| Field       | What it says, and the rule                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `signature` | the exact failure: `FlakeSignature.id` (test id, normalized first assertion, repo frames, platform). An entry without one waives nothing. |
| `platform`  | `any`, `darwin` or `linux`: a `darwin` entry does not cover a `linux` failure.                                                            |
| `ceiling`   | the failure rate that still counts as a flake: a number in (0, 0.25]. Above it the test is broken, not flaky.                             |
| `expires`   | the last day the entry may waive, at most **7 days** after `since` (`maxQuarantineDays`), and never in the past.                          |

An entry that lacks any of them (the entries written before 2026-12-14 lack all four) keeps its fix tracked by the
14-day age rule above, and waives nothing: a pass on a rerun never exonerates an intermittent regression on its own, so a
waiver needs a baseline signature, an owner, an expiry, a platform and a declared rate. Renewing an entry means a fresh
`since` and a new owner — never an edited date alone.

## `load-candidate.ts` — when load evidence warrants a proposal

```sh
node tooling/quarantine/load-candidate.ts receipt.json
node tooling/quarantine/load-candidate.ts --help
```

It reads one hand-written receipt, decodes it with a Schema, and prints a verdict: `candidate: yes`, or `candidate: no`
with every reason it found and the rule each one broke. It exits 0 for both verdicts — a `no` is an answer — and nonzero
when there is no receipt to judge: 1 for a file it cannot read or decode, 2 for no argument at all. It writes nothing,
runs no test and does not touch `quarantine.json` or the gate the list feeds.

A receipt is one subject, measured repeatedly:

```json
{
  "identity": {
    "commit": "8d728f5c65590965891c071f3d399f440282c0ee",
    "host": "vibe-linux",
    "vitest": "4.1.0",
    "project": "unit",
    "file": "plugins/pools/test/idle.test.ts",
    "name": "answers while the machine is loaded",
    "argv": ["vitest", "run", "--project", "unit", "plugins/pools/test/idle.test.ts"],
    "workers": 6
  },
  "trials": [
    {
      "identity": { "…": "the same eight fields, one copy per trial" },
      "loaded": {
        "before": { "load": 2.4, "sampledAt": "2026-12-01T09:00:00.000Z" },
        "result": "test-timeout",
        "otherFailures": []
      },
      "idle": {
        "before": { "load": 0.3, "sampledAt": "2026-12-01T09:01:00.000Z" },
        "result": "pass",
        "otherFailures": []
      }
    }
  ]
}
```

`load` is the host's **normalized** 1-minute load average: its `/proc/loadavg` first field divided by its core count, so
`1.5` means "half again as much runnable work as this machine has cores". It is sampled immediately _before_ the run whose
`result` follows, and `null` when no sample could be taken. `result` is one of `pass`, `test-timeout` (vitest's
`TestTimeoutError`), `other` (any other failure) or `missing` (skipped, or never reached). A trial pairs the loaded run with
the idle run after it, in that order.

### The thresholds it applies

| Number | Value | What it means                                                   |
| ------ | ----- | --------------------------------------------------------------- |
| loaded | 1.5   | a run at or above this normalized load is a high-pressure run   |
| idle   | 0.75  | a run at or below this is the low-pressure control              |
| trials | 3     | paired independent trials a proposal needs                      |
| fails  | 2     | of those loaded trials, how many must end in the `test-timeout` |

The verdict carries these four numbers it judged by, so a reader never has to reconstruct them.

### The rules, and why each one exists

- **identity** — the same reviewed commit (full 40-hex, not `main`), host label, vitest version, project, file, test,
  argv and worker count in the receipt and in every trial. A run under another revision, on another machine, with another
  argument list or another worker count is a different experiment, and two experiments cannot be pooled.
- **trials** — exactly three paired trials. One green rerun is evidence of nothing, and a single flake is not a rate.
- **sample** — both samples present and in order. Three copies of one run are one trial, so each sample must be later than
  the one before it; an unavailable load is not a measurement.
- **load** — the loaded run at or above 1.5 and the idle run at or below 0.75. A "loaded" run at 1.0 was not the
  experiment, and its timeout does not count towards the two.
- **result** — the test passed in every idle run, and failed with `TestTimeoutError` in at least two loaded runs. A
  low-pressure timeout, an unhandled failure or a missing/skipped result is a red to fix, not a flake to hide.
- **other-failure** — no other test failed in any trial. A target trial that breaks something else says nothing about the
  target.

### What a `candidate: yes` does not mean

Correlation, not causation: three loaded trials that time out against three idle passes show load is a plausible cause,
not that it is the only one. The command prints that a person still adds the entry by hand, with an owner, a reason and a
plan row, because a load-only proposal is a judgement about the evidence. It also cannot prove the entry quarantines only
the one case: an entry without a `name` covers the whole file, and this evaluator judges one test at a time. It is
written for unit files, which is what it reads; a quarantined system file is a person's entry, made by hand, and the
`quarantine` project runs it with the served-bundle home and the leak teardown the `system` project uses.

## Tests

`tooling/quarantine/test/quarantine.test.ts` checks the committed list and the age/owner/path rules; it reads the real
clock on purpose, because a quarantine expires on a calendar day.

`tooling/quarantine/test/load-candidate.test.ts` runs the evaluator over hand-written receipts, so every threshold edge
case is the same number on every machine and nothing waits on a real load average: three paired trials are a candidate,
and a single green rerun, another revision or host, a missing result, a low-pressure timeout, an unhandled failure, an
unavailable sample, an out-of-band load and a second failing test are not. It also runs the command as a child process to
read its verdict, its reasons, its nonzero exits, and the directory listing that proves it writes nothing.
