#!/usr/bin/env python3
"""Run a selector's selection for real on the tree with the bug, to calibrate the run-cost model of score.py.
Usage: calibrate.py <key>:<selector> ...   Appends to out/calibration.json."""
import json, os, sys

sys.path.insert(0, os.path.dirname(__file__))
from bench import BUGS, HOME, WT, checkout, plant, vitest_run, results  # noqa: E402

path = os.path.join(HOME, "out", "calibration.json")
rows = json.load(open(path)) if os.path.exists(path) else []
for spec in sys.argv[1:]:
    key, selector = spec.split(":")
    bug = BUGS[key]
    s = json.load(open(os.path.join(HOME, "out", key, "summary.json")))
    files = [] if selector == "full" else sorted(set(s[selector]["selected"]) & set(s["durations"]))
    checkout(bug[0])
    plant(bug)
    out = os.path.join(HOME, "out", key, f"calib-{selector}")
    wall, cpu, _ = vitest_run(files, out + ".json", out + ".time")
    failed = sorted(f for f, (st, _) in results(out + ".json").items() if st != "passed")
    plant(bug, on=False)
    rows.append({"key": key, "commit": bug[0], "selector": selector, "files": len(files) or len(s["durations"]), "wall": wall, "cpu": cpu, "failed": failed, "caught": sorted(set(failed) & set(s["ground_truth"]))})
    json.dump(rows, open(path, "w"), indent=1)
    print(key, selector, len(files), "files", round(wall), "s wall", round(cpu or 0), "s cpu", "caught", rows[-1]["caught"], flush=True)
