#!/usr/bin/env python3
"""land's recorder and selector, run as-is (evaluation only, not vendored), on a stratified sample of unit files.

Recording every unit file under strace costs 100-170 s per file on this host (1.9 s plain), so per commit the sample is:
every ground-truth file, plus SAMPLE files drawn from the union of the other selectors, plus SAMPLE from the remaining
unit files. land records the sample on C~1 (check with base = cand), then answers a dry-run check of C with the bug.
Usage: land.py <key> [<key>...]  after bench.py wrote out/<key>/summary.json.
"""
import json, os, random, re, shutil, subprocess, sys, time

sys.path.insert(0, os.path.dirname(__file__))
from bench import BUGS, HOME, ENV  # noqa: E402

LAND = os.path.expanduser("~/scratch/ataraxy/land-action/bin/inspect")
BASE, CAND = os.path.join(HOME, "wt-base"), os.path.join(HOME, "wt-cand")
SAMPLE = int(os.environ.get("LAND_SAMPLE", "20"))
ENV = dict(ENV, PATH=os.path.expanduser("~/scratch/ataraxy/_bin") + ":" + ENV["PATH"])


def git(tree, *a):
    return subprocess.run(["git", *a], cwd=tree, env=ENV, text=True, capture_output=True, check=True).stdout


def prepare(tree, rev):
    git(tree, "checkout", "-q", "-f", rev)
    git(tree, "clean", "-fdq")
    subprocess.run(["pnpm", "install", "--frozen-lockfile", "--offline", "--silent"], cwd=tree, env=ENV, capture_output=True)


def slug(f):
    return re.sub(r"[^A-Za-z0-9_-]+", "-", re.sub(r"\.test\.tsx?$", "", f)).strip("-")


def run_land(args, out):
    t0 = time.time()
    p = subprocess.run([LAND, *args, "--sensor", "strace", "--json"], env=ENV, text=True, capture_output=True)
    wall = time.time() - t0
    said = {}
    for line in reversed(p.stdout.splitlines()):
        if line.startswith("{"):
            said = json.loads(line)
            break
    json.dump({"rc": p.returncode, "wall": wall, "said": said, "stderr": p.stderr[-4000:]}, open(out, "w"), indent=1)
    return p.returncode, wall, said


def main(key):
    commit, kind, path, old, new = BUGS[key]
    out = os.path.join(HOME, "out", key)
    s = json.load(open(os.path.join(out, "summary.json")))
    universe = sorted(s["durations"])
    others = set()
    for k in ("vitest_related", "vitest_record", "module_graph"):
        others |= set(s[k]["selected"] or [])
    others &= set(universe)
    gt = set(s["ground_truth"])
    rng = random.Random(f"{key}-land")
    s1 = sorted(others - gt)
    s2 = sorted(set(universe) - others - gt)
    pick1 = rng.sample(s1, min(SAMPLE, len(s1)))
    pick2 = rng.sample(s2, min(SAMPLE, len(s2)))
    sample = sorted(gt | set(pick1) | set(pick2))
    # land caps a unit name's length, so a unit is named by its index and mapped back below
    names = {f"u{index}": f for index, f in enumerate(sample)}
    units = {name: {"command": f"node_modules/.bin/vitest run --project unit --no-cache --no-fsModuleCache {f}"} for name, f in names.items()}
    unit_file = os.path.join(out, "land-units.json")
    json.dump(units, open(unit_file, "w"))

    prepare(BASE, commit + "~1")
    prepare(CAND, commit)
    # one install, as one CI image would have: pnpm's prune stamp and Vitest's own caches are not part of the change
    for tree in (BASE, CAND):
        for cache in ("node_modules/.vite", "node_modules/.vitest-cache"):
            shutil.rmtree(os.path.join(tree, cache), ignore_errors=True)
    shutil.copy(os.path.join(BASE, "node_modules/.modules.yaml"), os.path.join(CAND, "node_modules/.modules.yaml"))
    full = os.path.join(CAND, path)
    text = open(full).read()
    assert text.count(old) == 1
    open(full, "w").write(text.replace(old, new))
    state = os.path.join(out, "land-state")
    shutil.rmtree(state, ignore_errors=True)
    os.makedirs(state)
    rc1, w1, rec = run_land(["check", "--base", BASE, "--cand", BASE, "--state", state, "--units-file", unit_file], os.path.join(out, "land-record.json"))
    rc2, w2, dry = run_land(["check", "--base", BASE, "--cand", CAND, "--state", state, "--units-file", unit_file, "--dry-run"], os.path.join(out, "land-dry.json"))
    by_slug = names
    why = {}
    for w in dry.get("why") or []:
        n, _, r = w.partition(": ")
        why[by_slug.get(n.replace("suite::", ""), n)] = r
    chosen = [by_slug.get(n.replace("suite::", ""), n) for n in (dry.get("chosen") or [])]
    result = {"sample": sample, "strata": {"gt": sorted(gt), "s1": pick1, "s1_size": len(s1), "s2": pick2, "s2_size": len(s2)},
              "record": {"rc": rc1, "wall": w1, "verdicts": rec.get("verdicts")}, "dry": {"rc": rc2, "wall": w2, "chosen": chosen, "why": why, "keys": sorted(dry)}}
    json.dump(result, open(os.path.join(out, "land.json"), "w"), indent=1)
    print(key, "sample", len(sample), "record rc", rc1, round(w1), "s; dry rc", rc2, round(w2), "s; chosen", len(chosen))


if __name__ == "__main__":
    for k in sys.argv[1:]:
        main(k)
