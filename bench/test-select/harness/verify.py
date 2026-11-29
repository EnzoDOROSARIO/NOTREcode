#!/usr/bin/env python3
"""Confirm each ground-truth candidate on its own: run the file alone with the bug and without it, alternating, twice
each. Only a file that fails both times with the bug and passes both times without it stays in the ground truth; a
subset rerun changes the load and so the flakes, which is why the batch reruns of bench.py are not enough.
Usage: BENCH_WT=<tree> verify.py <key> ...   Writes ground_truth_verified into out/<key>/summary.json."""
import json, os, sys

sys.path.insert(0, os.path.dirname(__file__))
from bench import BUGS, HOME, checkout, plant, vitest_run, results  # noqa: E402

for key in sys.argv[1:]:
    bug = BUGS[key]
    out = os.path.join(HOME, "out", key)
    p = os.path.join(out, "summary.json")
    s = json.load(open(p))
    candidates = sorted(s.get("ground_truth_batch", s["ground_truth"]))
    s["ground_truth_batch"] = candidates
    checkout(bug[0])
    log, kept = {}, []
    for f in candidates:
        runs = []
        for rep in range(2):
            for with_bug in (True, False):
                if with_bug:
                    plant(bug)
                name = os.path.join(out, f"verify-{rep}-{'bug' if with_bug else 'clean'}")
                vitest_run([f], name + ".json", name + ".time")
                status = results(name + ".json").get(f, ("missing", 0))[0]
                runs.append((with_bug, status))
                if with_bug:
                    plant(bug, on=False)
        log[f] = runs
        if all((st != "passed") == wb for wb, st in runs):
            kept.append(f)
    s["ground_truth_candidates"] = candidates
    s["ground_truth_runs"] = log
    s["ground_truth"] = kept
    json.dump(s, open(p, "w"), indent=1)
    print(key, "candidates", len(candidates), "verified", kept, flush=True)
