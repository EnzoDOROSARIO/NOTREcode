"""Classify unit test files by what they boot, from main's per-file durations (test-map results.json)."""
import json, os, re, sys, collections

ROOT = sys.argv[1]
RESULTS = sys.argv[2]
files = json.load(open(RESULTS))["projects"]["unit"]["files"]

MARKERS = {
    # in-process CLI/TUI/runtime boot: the whole builtin plugin set on a scratch home
    "runtime": re.compile(r"\brunCliIn\b|\brunMainIn\b|\bstartCli\b|\brunTui\b|\bruntimeLayer\b|\bbuiltinPlugins\b|from '@notrecode/runtime'|Runtime\.(local|server|worker)\(|\bstartServer\b"),
    "spawn": re.compile(r"\bChildProcess\b|ChildProcessSpawner|NodeChildProcessSpawner|\bspawn\(|\bexecFile\b|\bCommand\.make\b|\bfixtureClis\b|'jj'|\"jj\""),
    "network": re.compile(r"\bNodeHttpServer\b|\bmakeNodeHttpServer\b|\bHttpServer\.serve\b|\blisten\(|\bWebSocket\b"),
    "ui-scene": re.compile(r"\bHtmlScene\b|@effect/ui/testing|@effect/ui/html/testing"),
    "kernel": re.compile(r"\bmakeKernel\b|\bmakeKernelWithBus\b"),
    "sqlite": re.compile(r"\bSqlitePlatform\b|sql-sqlite"),
}
IMPORT = re.compile(r"from '(\.[^']+)'|import\('(\.[^']+)'\)")

cache = {}


def read(path):
    if path not in cache:
        try:
            cache[path] = open(path).read()
        except OSError:
            cache[path] = ""
    return cache[path]


def closure(path, depth=3, seen=None):
    seen = seen if seen is not None else set()
    if path in seen or depth < 0:
        return seen
    seen.add(path)
    for a, b in IMPORT.findall(read(path)):
        rel = a or b
        target = os.path.normpath(os.path.join(os.path.dirname(path), rel))
        # only follow test-side helpers (test/ dirs, testing modules, harnesses), not the implementation under test
        if "/test/" in target or "testing" in target or "harness" in target:
            closure(target, depth - 1, seen)
    return seen


rows = []
for f, v in files.items():
    path = os.path.join(ROOT, f)
    if not os.path.exists(path):
        continue
    text = "\n".join(read(p) for p in closure(path))
    tags = {k for k, rx in MARKERS.items() if rx.search(text)}
    if "runtime" in tags:
        cls = "runtime-boot"
    elif "spawn" in tags:
        cls = "spawns"
    elif "network" in tags:
        cls = "network"
    elif "ui-scene" in tags:
        cls = "ui-scene"
    elif "kernel" in tags:
        cls = "kernel"
    elif "sqlite" in tags:
        cls = "sqlite"
    else:
        cls = "pure"
    tests = len(re.findall(r"\b(it|test)(\.effect|\.live|\.scoped|\.scopedLive)?\(", read(path)))
    rows.append((cls, f, v["duration"] / 1000, tests, sorted(tags)))

total = sum(r[2] for r in rows)
by = collections.defaultdict(lambda: [0, 0.0, 0])
for cls, f, s, t, _ in rows:
    by[cls][0] += 1
    by[cls][1] += s
    by[cls][2] += t
print(f"files {len(rows)}  file-seconds {total:.0f}  tests~{sum(r[3] for r in rows)}")
print(f"{'class':14} {'files':>6} {'tests':>6} {'seconds':>8} {'share':>6} {'s/file':>7} {'p50':>6} {'p90':>6}")
for cls, (n, s, t) in sorted(by.items(), key=lambda kv: -kv[1][1]):
    ds = sorted(r[2] for r in rows if r[0] == cls)
    p = lambda q: ds[min(len(ds) - 1, int(q * len(ds)))]
    print(f"{cls:14} {n:6} {t:6} {s:8.0f} {100*s/total:5.1f}% {s/n:7.2f} {p(.5):6.2f} {p(.9):6.2f}")
# any spawn marker at all, regardless of class
sp = [r for r in rows if "spawn" in r[4]]
print(f"\nany spawn marker: {len(sp)} files, {sum(r[2] for r in sp):.0f} s ({100*sum(r[2] for r in sp)/total:.1f}%)")
rt = [r for r in rows if "runtime" in r[4]]
print(f"any runtime marker: {len(rt)} files, {sum(r[2] for r in rt):.0f} s ({100*sum(r[2] for r in rt)/total:.1f}%)")
print("\ntop 25 files:")
for cls, f, s, t, tags in sorted(rows, key=lambda r: -r[2])[:25]:
    print(f"{s:7.1f}s {t:4} {cls:13} {f}")
top = sorted(rows, key=lambda r: -r[2])
acc = 0
for i, r in enumerate(top):
    acc += r[2]
    if acc >= total / 2:
        print(f"\nhalf of file-seconds is in the slowest {i+1} files ({100*(i+1)/len(rows):.1f}%)")
        break
json.dump([{"class": r[0], "file": r[1], "seconds": round(r[2], 2), "tests": r[3], "tags": r[4]} for r in rows],
          open(os.path.join(os.path.dirname(__file__), "classified.json"), "w"), indent=0)
