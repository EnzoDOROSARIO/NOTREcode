#!/usr/bin/env python3
"""The old gate filters against the landed selector, on the same recorded inputs.

Before `tooling/test-select` there were two ways to ask which unit tests a change has to run: `vitest related <changed
files> --run --project unit` (what a land/check script ran) and `vitest run --project unit --changed <base>` (what CI
ran). This harness asks all three on the same disposable worktree, with the same change planted, the same worker count
and real processes, and writes what each one picked, how long picking took, how long the run took, what failed, and why
the selector fell back to a full run. A full-unit control on the same tree says which files were actually red, so a gate
that ran none of them is reported as false-safe instead of fast.

    gates.py --worktree ~/scratch/gs4-gates/wt --base 21130627f --out verification/bench/test-select/gates-results.json

The worktree must be a disposable `git worktree` checked out at `base`: this harness edits tracked files and, in the
cold case, moves the record aside. It refuses the checkout it lives in, and any main worktree.

Landed 2026-12-01 on the host in `host` of the results file. `score` is pure and is what `test_gates.py` pins.
"""

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))
VITEST = os.path.join("node_modules", "vitest", "vitest.mjs")
RECORD = os.path.join("node_modules", ".vitest", "vitest")
GNU_TIME = "/usr/bin/time"
GATES = ("related", "ci-changed", "landed")
ENV = {
    **os.environ,
    "CI": "1",
    "FORCE_COLOR": "0",
    "NO_COLOR": "1",
    # A run of this harness must not be carried by, or carry, anyone else's cached results.
    "VITEST_MIN_THREADS": os.environ.get("VITEST_MIN_THREADS", ""),
}

# The one file a case plants. `note` appends a comment line to a tracked file: which files a gate picks depends on the
# path and the record, not on what the edit says, so the edit stays content-only and every gate answers the same
# question. The two `add` cases write a new unit test file: the passing one is what a change that adds a test looks like,
# the failing one is the known red a control must catch.
PASSING = (
    "import { expect, test } from 'vitest'\n"
    "\n"
    'test("gate fixture: the added file runs", () => {\n'
    "  expect(1 + 1).toBe(2)\n"
    "})\n"
)
FAILING = (
    "import { expect, test } from 'vitest'\n"
    "\n"
    'test("gate fixture: the known red", () => {\n'
    "  expect(1 + 1).toBe(3)\n"
    "})\n"
)

CASES = {
    "module": {
        "kind": "recorded module",
        "plant": ("note", "plugins/fleet/src/coordinator.ts"),
        "changed": ["plugins/fleet/src/coordinator.ts"],
        "samples": 3,
    },
    "config": {
        "kind": "recorded config",
        "plant": ("note", "vitest.config.ts"),
        "changed": ["vitest.config.ts"],
        "samples": 1,
    },
    "global-setup": {
        "kind": "recorded global setup",
        "plant": ("note", "tooling/test-leaks/leaks.ts"),
        "changed": ["tooling/test-leaks/leaks.ts"],
        "samples": 1,
    },
    "new-file": {
        "kind": "added unit test file",
        "plant": ("add", "plugins/fleet/test/gate-fixture.test.ts", PASSING),
        "changed": ["plugins/fleet/test/gate-fixture.test.ts"],
        "samples": 3,
    },
    "known-red": {
        "kind": "known red",
        "plant": ("add", "plugins/fleet/test/gate-red.test.ts", FAILING),
        "changed": ["plugins/fleet/test/gate-red.test.ts"],
        "samples": 1,
        # The control for this case runs on the tree with the red in it: the control is what says the red is real.
        "control_on_tree": True,
        # The one red this case is judged on. Every other red on this host predates every change here.
        "known_red": ["plugins/fleet/test/gate-red.test.ts"],
    },
    "cold-no-map": {
        "kind": "cold, no record",
        "plant": ("note", "plugins/fleet/src/coordinator.ts"),
        "changed": ["plugins/fleet/src/coordinator.ts"],
        "samples": 1,
        "drop_record": True,
        # The question is what the selector answers with no record, so it asks before anything writes one back.
        "order": ("landed", "related", "ci-changed"),
    },
}


class HarnessError(Exception):
    """A refusal: the worktree, the base or the record is not what the comparison needs."""


def sh(args, cwd, timeout=3600):
    return subprocess.run(args, cwd=cwd, env=ENV, text=True, capture_output=True, timeout=timeout)


def git(worktree, *args):
    p = sh(["git", *args], cwd=worktree, timeout=120)
    if p.returncode != 0:
        raise HarnessError(f"`git {' '.join(args)}` failed in {worktree}: {p.stderr.strip()}")
    return p.stdout.strip()


def require_disposable_worktree(path, base):
    """The checkout the cases are planted in, and the base they are read against, or a refusal.

    Nothing here plants a bug, deletes a file or moves the record around outside the worktree the caller named: this
    refuses the checkout the harness lives in, any folder that is not a checkout root, the main worktree of its own
    repository, and a base the VCS does not know.
    """
    if not path or not os.path.isdir(path):
        raise HarnessError(f"--worktree {path!r} is not a folder")
    real = os.path.realpath(path)
    kept = os.path.realpath(REPO)
    if real == kept or real.startswith(kept + os.sep):
        raise HarnessError(
            f"--worktree {path} is inside the checkout this harness lives in ({kept}). Pass a disposable `git worktree add`ed copy.",
        )
    top = sh(["git", "rev-parse", "--show-toplevel"], cwd=real, timeout=60)
    if top.returncode != 0:
        raise HarnessError(f"--worktree {path} is not a git checkout: {top.stderr.strip()}")
    if os.path.realpath(top.stdout.strip()) != real:
        raise HarnessError(f"--worktree {path} is not the root of its checkout ({top.stdout.strip()})")
    first = sh(["git", "worktree", "list", "--porcelain"], cwd=real, timeout=60).stdout.splitlines()[:1]
    if first and os.path.realpath(first[0].replace("worktree ", "")) == real:
        raise HarnessError(
            f"--worktree {path} is the main worktree of its repository. Add a disposable one: `git worktree add --detach <path> <base>`.",
        )
    resolved = sh(["git", "rev-parse", base], cwd=real, timeout=60)
    if resolved.returncode != 0:
        raise HarnessError(f"--base {base!r} is not a revision this checkout knows: {resolved.stderr.strip()}")
    return resolved.stdout.strip()


def worker_count(worktree):
    """The `maxWorkers` the projects share: every gate runs the same configuration, so it is one number for all."""
    try:
        text = open(os.path.join(worktree, "vitest.config.ts")).read()
        found = [int(match) for match in re.findall(r"maxWorkers:\s*(\d+)", text)]
        return found[0] if found else None
    except Exception:
        return None


def pretty(path):
    """Never write a home directory into a committed file: `~/scratch/...` reads the same to a person."""
    home = os.path.expanduser("~")
    return f"~{path[len(home):]}" if path.startswith(home) else path


def host_facts(worktree):
    cpuinfo = open("/proc/cpuinfo").read() if os.path.exists("/proc/cpuinfo") else ""
    model = next((line.split(":", 1)[1].strip() for line in cpuinfo.splitlines() if line.startswith("model name")), "unknown")
    memory = next(
        (int(line.split()[1]) // 1024 // 1024 for line in open("/proc/meminfo") if line.startswith("MemTotal")),
        None,
    ) if os.path.exists("/proc/meminfo") else None
    uname = sh(["uname", "-srmo"], cwd="/").stdout.strip()
    return {
        "uname": uname,
        "cpu_model": model,
        "cores": os.cpu_count(),
        "memory_gb": memory,
        "node": sh(["node", "--version"], cwd="/").stdout.strip(),
        "vitest": sh(["node", os.path.join(worktree, VITEST), "--version"], cwd=worktree).stdout.strip(),
        "loadavg": os.getloadavg(),
        "gnu_time": os.path.exists(GNU_TIME),
    }


def last_three(path):
    try:
        parts = open(path).read().split()
        elapsed, user, system = (float(value) for value in parts[-3:])
        return elapsed, round(user + system, 2)
    except Exception:
        return None, None


def timed(args, cwd, time_file, timeout=5400):
    """One command, with GNU time's elapsed and CPU seconds when it is installed; the wall time is always there."""
    if os.path.exists(time_file):
        os.remove(time_file)
    started = time.time()
    if os.path.exists(GNU_TIME):
        p = subprocess.run([GNU_TIME, "-f", "%e %U %S", "-o", time_file, *args], cwd=cwd, env=ENV, text=True, capture_output=True, timeout=timeout)
    else:
        p = subprocess.run(args, cwd=cwd, env=ENV, text=True, capture_output=True, timeout=timeout)
    wall = round(time.time() - started, 2)
    elapsed, cpu = last_three(time_file)
    return {
        "wall_s": round(elapsed if elapsed is not None else wall, 2),
        "cpu_s": cpu,
        "exit": p.returncode,
        "stdout": p.stdout,
        "stderr": p.stderr,
    }


def report(path):
    """(files collected, files not passed) from a Vitest JSON report, or (None, []) when it wrote none."""
    try:
        data = json.load(open(path))
    except Exception:
        return None, []
    files = data.get("testResults") or []
    failing = sorted(os.path.relpath(entry["name"], WORKTREE) for entry in files if entry.get("status") != "passed")
    return len(files), failing


def record_state(worktree):
    """How many test files the record knows, folded over every record directory the cache holds."""
    files = 0
    directories = 0
    for directory in sorted(glob.glob(os.path.join(worktree, RECORD, "*"))):
        try:
            data = json.load(open(os.path.join(directory, "dependencies.json")))
        except Exception:
            continue
        dirs = data.get("projects") or {}
        unit = dirs.get("unit") or {}
        if not unit:
            continue
        directories += 1
        files += len(unit.get("files") or {})
    return {"directories": directories, "files": files}


def apply_case(worktree, name, base):
    """Plant the case's change and commit it, so every gate reads the change the way a landing presents it.

    A committed change is what a gate is asked on: `git diff <base>` names an added file only once it is in the tree, and
    `vitest --changed <base>` reads the same diff. Planting without committing would hand the two old baselines an empty
    change and score their silence as precision.
    """
    entry = CASES[name]
    plant = entry["plant"]
    if plant[0] == "note":
        path = os.path.join(worktree, plant[1])
        with open(path) as handle:
            text = handle.read()
        with open(path, "w") as handle:
            handle.write(text.rstrip("\n") + f"\n// verification/bench/test-select gates: {name} case\n")
    else:
        path = os.path.join(worktree, plant[1])
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as handle:
            handle.write(plant[2])
    if entry.get("drop_record"):
        stored = os.path.join(worktree, RECORD + ".gates-backup")
        shutil.rmtree(stored, ignore_errors=True)
        original = os.path.join(worktree, RECORD)
        if os.path.isdir(original):
            os.rename(original, stored)
    planted = sh(["git", "add", "-A"], cwd=worktree, timeout=300)
    if planted.returncode != 0:
        raise HarnessError(f"could not stage case {name}: {planted.stderr.strip()}")
    committed = sh(
        ["git", "-c", "user.name=gate-bench", "-c", "user.email=gate-bench@localhost", "-c", "commit.gpgsign=false", "commit", "-m", f"bench: {name} case", "--no-verify"],
        cwd=worktree,
        timeout=300,
    )
    if committed.returncode != 0:
        raise HarnessError(f"could not commit case {name}: {committed.stderr.strip() or committed.stdout.strip()}")
    return list(entry["changed"])


def drop_record(worktree):
    """Nothing to answer from: the record a previous gate in this sample wrote is removed again."""
    shutil.rmtree(os.path.join(worktree, RECORD), ignore_errors=True)


def restore(worktree, base):
    """Undo a case: the commit it made, every file it added, and the record it moved aside."""
    sh(["git", "reset", "--hard", base], cwd=worktree, timeout=300)
    sh(["git", "clean", "-fdq"], cwd=worktree, timeout=300)
    stored = os.path.join(worktree, RECORD + ".gates-backup")
    if os.path.isdir(stored):
        shutil.rmtree(os.path.join(worktree, RECORD), ignore_errors=True)
        os.rename(stored, os.path.join(worktree, RECORD))


def changed_paths(worktree, base):
    out = git(worktree, "diff", "--name-status", base)
    return sorted({line.split("\t")[-1] for line in out.splitlines() if line.strip()})


def vitest_argv(worktree, kind, files=()):
    return ["node", os.path.join(worktree, VITEST), *kind, *files]


def run_gate(worktree, scratch, case, gate, base, index):
    """One gate: what it picked, how long picking took, and what running the pick did."""
    tag = f"{case}-{gate}-{index}"
    out = os.path.join(scratch, f"{tag}.json")
    stamp = os.path.join(scratch, f"{tag}.time")
    selection_cpu = 0.0
    if gate == "landed":
        asked = timed(["node", "--run", "test:select", "--", "--json", "--base", base], worktree, stamp + ".select", timeout=600)
        try:
            answer = json.loads(asked["stdout"].strip().splitlines()[-1])
        except Exception:
            raise HarnessError(f"`node --run test:select --json` did not answer with JSON: {asked['stdout'][-500:]} {asked['stderr'][-500:]}")
        selection_cpu = asked["cpu_s"] or 0.0
        fallback = answer.get("reason") if answer.get("_tag") == "Full" else None
        files = [] if fallback is not None else list(answer.get("files") or [])
        ran = timed(vitest_argv(worktree, ["run", "--project", "unit"], files) + ["--reporter=json", f"--outputFile={out}"], worktree, stamp)
        row = {
            "selected": len(files) if fallback is None else "all",
            "selection_s": asked["wall_s"],
            "run_s": ran["wall_s"],
            "total_s": round(asked["wall_s"] + ran["wall_s"], 2),
            "selection_fused": False,
            "fallback": fallback,
            "fallback_paths": answer.get("paths") if fallback is not None else None,
            "unrecorded": len(answer.get("unrecorded") or []) if fallback is None else None,
        }
    elif gate == "related":
        files = changed_paths(worktree, base)
        ran = timed(vitest_argv(worktree, ["related", *files, "--run", "--project", "unit"]) + ["--reporter=json", f"--outputFile={out}"], worktree, stamp)
        row = {
            "selected": None,
            "selection_s": None,
            "selection_fused": True,
            "run_s": ran["wall_s"],
            "total_s": ran["wall_s"],
            "fallback": None,
        }
    elif gate == "ci-changed":
        listing = os.path.join(scratch, f"{tag}.list.json")
        asked = timed(vitest_argv(worktree, ["list", "--project", "unit", "--changed", base, "--filesOnly", f"--json={listing}"]), worktree, stamp + ".select")
        selection_cpu = asked["cpu_s"] or 0.0
        try:
            picked = len(json.load(open(listing)))
        except Exception:
            picked = None
        ran = timed(vitest_argv(worktree, ["run", "--project", "unit", "--changed", base]) + ["--reporter=json", f"--outputFile={out}"], worktree, stamp)
        row = {
            "selected": picked,
            "selection_s": asked["wall_s"],
            "selection_fused": False,
            "run_s": ran["wall_s"],
            "total_s": round(asked["wall_s"] + ran["wall_s"], 2),
            "fallback": None,
        }
    else:
        raise HarnessError(f"unknown gate {gate}")
    collected, failing = report(out)
    row.update(
        {
            "ran": collected,
            "exit": ran["exit"],
            "failing": failing,
            "cpu_s": (None if ran["cpu_s"] is None else round(ran["cpu_s"] + selection_cpu, 2)),
            "record": record_state(worktree),
        }
    )
    if collected is None:
        row["note"] = (ran["stderr"] or ran["stdout"])[-400:]
    if row["selected"] is None:
        row["selected"] = collected
    return row


def run_control(worktree, scratch, tag, write_record=False):
    out = os.path.join(scratch, f"{tag}.json")
    stamp = os.path.join(scratch, f"{tag}.time")
    extra = ["--experimental.recordDependencies"] if write_record else []
    ran = timed(vitest_argv(worktree, ["run", "--project", "unit"]) + extra + ["--reporter=json", f"--outputFile={out}"], worktree, stamp)
    collected, failing = report(out)
    row = {"files": collected, "exit": ran["exit"], "failing": failing, "wall_s": ran["wall_s"], "cpu_s": ran["cpu_s"], "writes_record": write_record}
    if collected is None:
        row["note"] = (ran["stderr"] or ran["stdout"])[-400:]
    return row


def verify_control(worktree, scratch, name, control):
    """Rerun the control's red files on their own tree: a file that passes now failed under the whole suite's load.

    The host is shared with other agents, so a full run fails files a smaller run does not (the earlier bench lost two
    files this way). Only a red that reproduces is evidence a gate missed something; the rest is recorded as what it is.
    """
    files = list(control.get("failing") or [])
    if not files:
        return {"files": 0, "ran": 0, "failing": [], "wall_s": 0.0, "cpu_s": 0.0, "exit": 0, "reran": False}
    out = os.path.join(scratch, f"{name}-control-verify.json")
    stamp = os.path.join(scratch, f"{name}-control-verify.time")
    ran = timed(vitest_argv(worktree, ["run", "--project", "unit"], files) + ["--reporter=json", f"--outputFile={out}"], worktree, stamp)
    collected, failing = report(out)
    return {
        "files": len(files),
        "ran": collected,
        "failing": failing,
        "wall_s": ran["wall_s"],
        "cpu_s": ran["cpu_s"],
        "exit": ran["exit"],
        "reran": True,
    }


def attributed_red(control):
    """The reds a gate is judged against.

    Not every red a full run prints is the change's: this host has files that fail at `main` with no change planted, and a
    gate cannot be blamed for not running one. `attributed` is what the harness could pin on the case — the planted
    fixture, and for a tree with no planted red, nothing the base already fails.
    """
    if "attributed" in control:
        return sorted(set(control["attributed"] or []))
    reproduced = control.get("reproduced")
    if isinstance(reproduced, dict) and "failing" in reproduced:
        return sorted(set(reproduced["failing"]))
    return sorted(set(control.get("failing") or []))


def finding(case, gate, kind, detail):
    return {"case": case, "gate": gate, "kind": kind, "detail": detail}


def gate_problems(row):
    """Why a gate row is not a measurement. A fused gate may withhold `selection_s`; nothing else may be withheld."""
    problems = []
    if not isinstance(row, dict):
        return ["the row is not an object"]
    for key in ("selected", "exit", "failing", "fallback"):
        if key not in row:
            problems.append(f"no {key}")
    for key in ("run_s", "total_s"):
        if row.get(key) is None:
            problems.append(f"no {key} seconds")
    if row.get("selection_s") is None and not row.get("selection_fused"):
        problems.append("no selection seconds, and the gate is not marked as fusing selection into its run")
    return problems


def anomalies(cases):
    """Answers that are not false-safe and not measurements: a gate that named no file while something ran anyway.

    `node --run test:select --run` hands an empty selection to `vitest run`, which collects the whole project: safe, and
    paid for in full. It is recorded so the cost is visible, not scored as a miss.
    """
    found = []
    for case in cases:
        for sample in case.get("samples") or []:
            for gate, row in ((sample or {}).get("gates") or {}).items():
                if not isinstance(row, dict):
                    continue
                if row.get("selected") == 0 and (row.get("ran") or 0) > 0:
                    found.append(
                        finding(
                            case.get("name"),
                            gate,
                            "no-answer",
                            f"named no file, and the run collected {row['ran']} of them",
                        ),
                    )
    return found


def score(cases):
    """Which gate answers can be trusted, and which are false-safe, over the rows a run wrote.

    A gate is false-safe when the full-unit control on the same tree failed a file and the gate ran none of it: either it
    claimed empty, or it ran other files. A row without its timings, a case without a sample and a control that does not
    say what it collected and failed are all refused rather than scored, because each one would read as a green.
    """
    findings = []
    false_safe = []
    judged = []
    for case in cases:
        name = case.get("name")
        control = case.get("control")
        if control is None:
            findings.append(finding(name, None, "uncontrolled", "no full-unit control ran on this tree, so no gate answer here can be called safe"))
            continue
        malformed = [key for key in ("files", "exit", "failing", "wall_s", "cpu_s") if key not in control]
        if malformed:
            findings.append(finding(name, None, "malformed-control", f"the control receipt does not say {', '.join(malformed)}"))
            continue
        if control.get("files") is None:
            findings.append(finding(name, None, "malformed-control", "the control run wrote no report: it collected an unknown number of files"))
            continue
        samples = case.get("samples") or []
        if not samples:
            findings.append(finding(name, None, "missing-sample", "no sample rows: the case was not measured"))
            continue
        known = case.get("known_red") or []
        red = attributed_red(control)
        for fixture in known:
            if "attributed" in control and fixture not in red:
                findings.append(
                    finding(name, None, "fixture-not-red", f"the planted fixture {fixture} did not fail its own control, so this case judges nothing"),
                )
        for index, sample in enumerate(samples):
            rows = (sample or {}).get("gates") or {}
            for gate in GATES:
                if gate not in rows:
                    findings.append(finding(name, gate, "missing-gate", f"sample {index} has no {gate} row"))
            for gate, row in rows.items():
                for problem in gate_problems(row):
                    findings.append(finding(name, gate, "missing-timing", f"sample {index}: {problem}"))
                if not red:
                    judged.append({"case": name, "gate": gate, "verdict": "nothing-to-catch", "red": 0})
                    continue
                if row.get("failing") and set(row["failing"]) & set(red):
                    judged.append({"case": name, "gate": gate, "verdict": "caught", "red": len(red)})
                    continue
                ran = row.get("ran")
                if not ran:
                    detail = f"claims empty: the control failed {len(red)} file(s) and this gate ran none of them"
                else:
                    detail = f"missed: ran {ran} file(s), none of the {len(red)} the control failed"
                false_safe.append(finding(name, gate, "false-safe", detail))
                judged.append({"case": name, "gate": gate, "verdict": "false-safe", "red": len(red)})
    failing = bool(findings or false_safe)
    return {
        "status": "fail" if failing else "pass",
        "findings": findings,
        "false_safe": false_safe,
        "judged": judged,
        "anomalies": anomalies(cases),
    }


def plan(only, samples):
    names = [name for name in CASES if only is None or name in only]
    return [(name, samples or CASES[name].get("samples", 1)) for name in names]


def orders(count, first=GATES):
    """Old gates first, then the selector; reversed on the next sample, so neither side always runs on a warmer machine."""
    for index in range(count):
        yield list(first) if index % 2 == 0 else list(reversed(first))


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--worktree", required=True, help="a disposable git worktree, checked out at --base")
    parser.add_argument("--base", required=True, help="the revision the planted change is read against")
    parser.add_argument("--out", default=os.path.join(REPO, "verification", "bench", "test-select", "gates-results.json"))
    parser.add_argument("--cases", default=None, help="comma-separated case names (default: every case)")
    parser.add_argument("--samples", type=int, default=None, help="warm samples per case (default: the case's own count)")
    parser.add_argument("--cold", action="store_true", help="write the record with a full unit run first, even if one exists")
    parser.add_argument("--no-cold", action="store_true", help="use the record this worktree already has")
    parser.add_argument("--dry-run", action="store_true", help="print the plan and what the worktree refuses")
    parser.add_argument(
        "--verify-controls",
        action="store_true",
        help="rerun each control's red files on their own tree and rescore, so the host's load is not read as a gate's miss",
    )
    options = parser.parse_args(argv)

    global WORKTREE
    WORKTREE = os.path.realpath(options.worktree)
    base = require_disposable_worktree(WORKTREE, options.base)
    if git(WORKTREE, "rev-parse", "HEAD") != base:
        raise HarnessError(f"the worktree is at {git(WORKTREE, 'rev-parse', 'HEAD')}, not at --base {base}: check it out at the base first")
    dirty = git(WORKTREE, "status", "--porcelain")
    if dirty:
        raise HarnessError(f"the worktree has uncommitted changes, so a planted case would be indistinguishable:\n{dirty}")

    only = None if options.cases is None else [name.strip() for name in options.cases.split(",") if name.strip()]
    unknown = [name for name in (only or []) if name not in CASES]
    if unknown:
        raise HarnessError(f"unknown case(s) {', '.join(unknown)}; the corpus is {', '.join(CASES)}")
    todo = plan(only, options.samples)
    if options.dry_run:
        print(json.dumps({"worktree": WORKTREE, "base": base, "plan": todo, "record": record_state(WORKTREE)}, indent=1))
        return 0

    scratch = tempfile.mkdtemp(prefix="gates-")
    if options.verify_controls:
        results = json.load(open(options.out))
        # One control, one rerun: the cases that share the base control share its answer.
        seen = {}
        baseline = []
        try:
            for case in results["cases"]:
                if not case.get("control"):
                    continue
                name = case["name"]
                case["known_red"] = CASES[name].get("known_red")
                if CASES[name].get("control_on_tree"):
                    apply_case(WORKTREE, name, base)
                control = case["control"]
                key = ("tree", name) if CASES[name].get("control_on_tree") else tuple(control.get("failing") or [])
                if key not in seen:
                    seen[key] = verify_control(WORKTREE, scratch, name, control)
                control["reproduced"] = seen[key]
                reproduced = seen[key]["failing"]
                known = CASES[name].get("known_red")
                if known:
                    # A planted fixture is the case's own red: it fails on its tree or the control is not evidence.
                    control["attributed"] = [file for file in reproduced if file in known]
                else:
                    # Nothing was planted in this tree: what the base already fails cannot be a gate's miss.
                    if key in seen and not baseline:
                        baseline = list(reproduced)
                    control["attributed"] = [file for file in reproduced if file not in baseline]
                print(
                    f"{name}: {len(control.get('failing') or [])} controlled red(s), {len(control['reproduced']['failing'])} reproduced"
                    f" ({control['reproduced']['wall_s']} s)",
                    flush=True,
                )
                restore(WORKTREE, base)
            results["scorecard"] = score(results["cases"])
            with open(options.out, "w") as handle:
                json.dump(results, handle, indent=1)
                handle.write("\n")
            print(json.dumps({"status": results["scorecard"]["status"], "false_safe": results["scorecard"]["false_safe"]}, indent=1))
            return 0 if results["scorecard"]["status"] == "pass" else 1
        finally:
            restore(WORKTREE, base)

    results = {
        "schema": 1,
        "base": base,
        "worktree": pretty(WORKTREE),
        "host": host_facts(WORKTREE),
        "workers": worker_count(WORKTREE),
        "note": "one cold record, then warm samples; the full-unit control is the cold run itself",
        "cold": {},
        "cases": [],
    }
    if os.path.exists(options.out) and options.samples is None:
        try:
            prior = json.load(open(options.out))
            results["cases"] = [case for case in prior.get("cases", []) if case.get("name") not in dict(todo)]
            results["cold"] = prior.get("cold") or {}
        except Exception:
            pass

    def save():
        results["scorecard"] = score(results["cases"])
        with open(options.out, "w") as handle:
            json.dump(results, handle, indent=1)
            handle.write("\n")

    try:
        if not options.no_cold:
            # Cold is cold: no record to answer from and no transform cache to load a module out of, so the number is
            # the first run this checkout pays, not a re-run of a warm one.
            shutil.rmtree(os.path.join(WORKTREE, "node_modules", ".vitest"), ignore_errors=True)
            shutil.rmtree(os.path.join(WORKTREE, "node_modules", ".vite"), ignore_errors=True)
            results["cold"]["reset"] = True
            print(f"cold record on {base}: full unit run, record and transform cache removed", flush=True)
            control = run_control(WORKTREE, scratch, "cold-record", write_record=True)
            results["cold"] = {"record": control, "record_after": record_state(WORKTREE)}
            save()
            print(f"  control {control['files']} files, {len(control['failing'])} red, {control['wall_s']} s wall", flush=True)
        if not results["cold"].get("record"):
            raise HarnessError("no cold record: pass --cold (or drop --no-cold) so the full-unit control exists")

        for name, samples in todo:
            entry = CASES[name]
            print(f"case {name} ({entry['kind']}), {samples} warm sample(s)", flush=True)
            control = results["cold"]["record"] if not entry.get("control_on_tree") else None
            if entry.get("control_on_tree"):
                apply_case(WORKTREE, name, base)
                control = run_control(WORKTREE, scratch, f"{name}-control")
                print(f"  control on the red tree: {control['files']} files, {control['failing']} red", flush=True)
                restore(WORKTREE, base)
            case = {
                "name": name,
                "kind": entry["kind"],
                "changed": entry["changed"],
                "known_red": entry.get("known_red"),
                "control": control,
                "samples": [],
            }
            index = 0
            for order in orders(samples, entry.get("order", GATES)):
                if index:
                    restore(WORKTREE, base)
                changed = apply_case(WORKTREE, name, base)
                if sorted(changed_paths(WORKTREE, base)) != sorted(changed):
                    restore(WORKTREE, base)
                    raise HarnessError(f"case {name} planted {changed} but the VCS names {changed_paths(WORKTREE, base)}")
                sample = {
                    "order": order,
                    "gates": {},
                    "record_before": record_state(WORKTREE),
                    "loadavg": [round(value, 2) for value in os.getloadavg()],
                }
                for gate in order:
                    if entry.get("drop_record"):
                        drop_record(WORKTREE)
                    row = run_gate(WORKTREE, scratch, name, gate, base, index)
                    sample["gates"][gate] = row
                    print(
                        f"  [{index}] {gate}: picked {row['selected']}, ran {row['ran']}, {row['total_s']} s"
                        f" ({row['selection_s']} select + {row['run_s']} run), {len(row['failing'])} red"
                        f"{', fallback ' + str(row['fallback']) if row.get('fallback') else ''}",
                        flush=True,
                    )
                sample["record_after"] = record_state(WORKTREE)
                case["samples"].append(sample)
                index += 1
            restore(WORKTREE, base)
            results["cases"] = [existing for existing in results["cases"] if existing["name"] != name] + [case]
            save()
        return 0 if results["scorecard"]["status"] == "pass" else 1
    finally:
        restore(WORKTREE, base)
        shutil.rmtree(scratch, ignore_errors=True)


WORKTREE = ""


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except HarnessError as error:
        print(f"gates: {error}", file=sys.stderr)
        sys.exit(2)
