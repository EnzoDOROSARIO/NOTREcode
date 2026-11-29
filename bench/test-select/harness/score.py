#!/usr/bin/env python3
"""Score every selector on every benchmarked commit; print the raw table and the medians as Markdown.

Run cost is the real run of that exact file set when calibrate.py ran it (most sets), else a model from the full run's
per-file times (marked ≈). land is measured on a stratified sample where land.json exists, else derived (marked).
"""
import json, os, statistics, sys

sys.path.insert(0, os.path.dirname(__file__))
from bench import BUGS, HOME  # noqa: E402

BOOT_WALL, BOOT_CPU = 3.8, 5.0
SELECTORS = ["vitest_related", "module_graph", "vitest_record", "land", "combo"]
LABEL = {"vitest_related": "(a) `vitest related`", "module_graph": "(b) oxc graph", "vitest_record": "(c) runtime map", "land": "(d) land, as-is", "combo": "(e) combo"}
NAN = float("nan")


def load(path, default=None):
    return json.load(open(path)) if os.path.exists(path) else default


def model(durations, files, full):
    total = sum(durations.values()) or 1
    share = sum(durations.get(f, 0) for f in files) / total
    if not files:
        return 0.0, 0.0
    return BOOT_WALL + max(0.0, full["wall"] - BOOT_WALL) * share, (full["user"] + full["sys"]) * share + BOOT_CPU


def main():
    calib = load(os.path.join(HOME, "out", "calibration.json"), [])
    rows = []
    for key in BUGS:
        out = os.path.join(HOME, "out", key)
        s = load(os.path.join(out, "summary.json"))
        if not s:
            continue
        universe = set(s["durations"])
        gt = set(s["ground_truth"])
        changed = set(s["changed"])
        sets = {k: frozenset(set(s[k]["selected"] or []) & universe) for k in ("vitest_related", "module_graph", "vitest_record")}
        measured = {}
        for c in calib:
            if c["key"] != key or c.get("commit", s["commit"]) != s["commit"]:
                continue
            files = frozenset(universe) if c["selector"] == "full" else sets.get(c["selector"])
            if files is not None:
                measured[files] = (c["wall"], c["cpu"])
        full_real = measured.get(frozenset(universe))
        full = {"wall": s["bug_full"]["wall"], "cpu": s["bug_full"]["user"] + s["bug_full"]["sys"]}

        def cost(files):
            if not files:
                return 0.0, 0.0, False
            if frozenset(files) in measured:
                w, c = measured[frozenset(files)]
                return w, c, False
            w, c = model(s["durations"], files, s["bug_full"])
            return w, c, True

        r = {"key": key, "kind": s["kind"], "commit": s["commit"], "gt": len(gt), "universe": len(universe), "changed": len(changed),
             "full_wall": (full_real or (full["wall"], 0))[0], "full_cpu": (full_real or (0, full["cpu"]))[1], "full_measured_quiet": bool(full_real), "sel": {}}
        for k, files in sets.items():
            w, c, est = cost(files)
            r["sel"][k] = {"n": len(files), "select": s[k]["select_wall"], "wall": w, "cpu": c, "hit": len(files & gt), "est": est}
        land = load(os.path.join(out, "land.json")) or load(os.path.join(out, "land-v1.json"))
        land_readers = set()
        if land:
            chosen = set(land["dry"]["chosen"])
            st = land["strata"]
            n = len(chosen & set(st["gt"]))
            for pick, size in ((st["s1"], st["s1_size"]), (st["s2"], st["s2_size"])):
                if pick:
                    n += len(chosen & set(pick)) / len(pick) * size
            # scaled from the sample, so its run cost is the full run's in proportion to the files it would run
            share = n / len(universe)
            r["sel"]["land"] = {"n": round(n), "select": land["dry"]["wall"], "wall": r["full_wall"] * share, "cpu": r["full_cpu"] * share, "hit": len(chosen & gt), "est": True, "how": "sampled"}
            land_readers = {f for f, why in land["dry"]["why"].items() if "read changed: file:" in why and not why.split("file:", 1)[1].endswith((".ts", ".tsx"))}
        elif any(c.endswith((".test.ts", ".test.tsx")) for c in changed):
            w, c, _ = cost(universe)
            r["sel"]["land"] = {"n": len(universe), "select": NAN, "wall": w, "cpu": c, "hit": len(gt), "est": True, "how": "derived"}
        combo = set(sets["vitest_record"])
        if s["added"]:
            combo |= set(sets["module_graph"])
        combo |= land_readers & universe
        w, c, est = cost(combo)
        r["sel"]["combo"] = {"n": len(combo), "select": max(s["vitest_record"]["select_wall"], s["module_graph"]["select_wall"] if s["added"] else 0), "wall": w, "cpu": c, "hit": len(combo & gt), "est": est}
        rows.append(r)
    json.dump(rows, open(os.path.join(HOME, "out", "scores.json"), "w"), indent=1)

    def prec(x):
        return x["hit"] / x["n"] if x["n"] else 0.0

    def num(v, fmt="{:.0f}"):
        return "—" if v != v else fmt.format(v)

    print("| commit | kind | caught by | selector | selected | select s | run wall s | run CPU s | caught | precision |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for r in rows:
        print(f"| `{r['commit']}` | {r['kind']} | {r['gt']} file(s) | full unit run | {r['universe']} | — | {num(r['full_wall'])} | {num(r['full_cpu'])} | {'yes' if r['gt'] else '—'} | {r['gt'] / r['universe']:.3f} |")
        for k in SELECTORS:
            x = r["sel"].get(k)
            if not x:
                continue
            caught = "—" if not r["gt"] else (f"{x['hit']}/{r['gt']}" if x["hit"] else f"**0/{r['gt']}**")
            mark = "≈" if x["est"] else ""
            label = LABEL[k] + (f" ({x['how']})" if x.get("how") else "")
            print(f"| | | | {label} | {mark}{x['n']} | {num(x['select'], '{:.1f}')} | {mark}{num(x['wall'])} | {mark}{num(x['cpu'])} | {caught} | {prec(x):.3f} |")
    print()
    print("| selector | median selected | median select s | median run wall s | median run CPU s | caught (commits) | median recall | median precision | false-safe |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    med = statistics.median
    with_gt = [r for r in rows if r["gt"]]
    print(f"| full unit run | {med([r['universe'] for r in rows]):.0f} | — | {med([r['full_wall'] for r in rows]):.0f} | {med([r['full_cpu'] for r in rows]):.0f} | {len(with_gt)}/{len(with_gt)} | 1.00 | {med([r['gt'] / r['universe'] for r in with_gt]):.3f} | 0 |")
    for k in SELECTORS:
        xs = [r["sel"][k] for r in rows if k in r["sel"]]
        gs = [(r["sel"][k], r["gt"]) for r in with_gt if k in r["sel"]]
        if not xs:
            continue
        caught = sum(1 for x, _ in gs if x["hit"])
        sel_times = [x["select"] for x in xs if x["select"] == x["select"]]
        print(f"| {LABEL[k]} | {med([x['n'] for x in xs]):.0f} | {num(med(sel_times) if sel_times else NAN, '{:.1f}')} | {med([x['wall'] for x in xs]):.0f} | {med([x['cpu'] for x in xs]):.0f} | {caught}/{len(gs)} | {med([x['hit'] / g for x, g in gs]):.2f} | {med([prec(x) for x, _ in gs]):.3f} | {len(gs) - caught} |")


if __name__ == "__main__":
    main()
