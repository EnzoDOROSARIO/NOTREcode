"""What a gate comparison must refuse to call green.

The comparison itself (`gates.py`) runs real commands on a disposable worktree and takes an hour; the rules that decide
whether its numbers mean anything are pure, and they are what these tests pin: a row where the full-unit control catches a
known red but the gate ran none of it is false-safe and fails the scorecard, a row without a timing or a sample is not a
measurement, and a control receipt that does not say what was red cannot judge anything.

Run: python3 -m unittest discover -s verification/bench/test-select/harness -p test_gates.py
"""

import unittest

import gates


def timing(**over):
    row = {"wall_s": 10.0, "cpu_s": 20.0, "exit": 0}
    row.update(over)
    return row


def control(**over):
    """A full-unit run: what it collected, what it failed, and what it cost."""
    row = {"files": 872, "exit": 0, "failing": [], **timing()}
    row.update(over)
    return row


def gate(**over):
    """One gate's answer: how many files it picked, how long picking took, how long the run took, and what failed."""
    row = {
        "selected": 12,
        "ran": 12,
        "selection_s": 0.9,
        "run_s": 6.1,
        "total_s": 7.0,
        "selection_fused": False,
        "exit": 0,
        "failing": [],
        "fallback": None,
        **timing(),
    }
    row.update(over)
    return row


def sample(**over):
    """All three gates answered; a keyword overrides the ones it names, so a fixture says only what it changes."""
    row = {"order": ["landed", "related", "ci-changed"], "gates": {"landed": gate(), "related": gate(), "ci-changed": gate()}}
    row["gates"].update(over.pop("gates", {}))
    row.update(over)
    return row


def case(**over):
    row = {
        "name": "module",
        "kind": "recorded module",
        "changed": ["plugins/fleet/src/coordinator.ts"],
        "control": control(),
        "samples": [sample()],
    }
    row.update(over)
    return row


def kinds(result):
    return sorted({finding["kind"] for finding in result["findings"]})



class ScorecardTest(unittest.TestCase):
    def test_a_green_case_passes(self):
        result = gates.score([case()])
        self.assertEqual(result["status"], "pass", result["findings"])
        self.assertEqual(result["false_safe"], [])

    def test_control_red_but_the_gate_claims_empty_is_false_safe(self):
        """The one row the whole comparison exists for: nothing ran, and a unit test that would have failed did not."""
        red = "plugins/fleet/test/coordinator.test.ts"
        result = gates.score(
            [
                case(
                    control=control(exit=1, failing=[red]),
                    samples=[
                        sample(
                            gates={
                                "landed": gate(selected=0, ran=0, run_s=0.0, failing=[]),
                                "related": gate(failing=[red]),
                                "ci-changed": gate(failing=[red]),
                            }
                        )
                    ],
                )
            ]
        )
        self.assertEqual(result["status"], "fail")
        self.assertEqual(len(result["false_safe"]), 1, result["findings"])
        self.assertEqual(result["false_safe"][0]["gate"], "landed")
        self.assertIn("empty", result["false_safe"][0]["detail"])

    def test_control_red_but_the_gate_ran_other_files_only_is_false_safe(self):
        red = "plugins/fleet/test/coordinator.test.ts"
        result = gates.score(
            [
                case(
                    control=control(exit=1, failing=[red]),
                    samples=[
                        sample(
                            gates={
                                "landed": gate(selected=300, ran=300, failing=["plugins/web/test/other.test.ts"]),
                                "related": gate(failing=[red]),
                                "ci-changed": gate(failing=[red]),
                            }
                        )
                    ],
                )
            ]
        )
        self.assertEqual(result["status"], "fail")
        self.assertEqual([finding["gate"] for finding in result["false_safe"]], ["landed"])
        self.assertIn("missed", result["false_safe"][0]["detail"])

    def test_a_gate_that_ran_a_red_file_is_not_false_safe(self):
        red = "plugins/fleet/test/coordinator.test.ts"
        result = gates.score(
            [
                case(
                    control=control(exit=1, failing=[red]),
                    samples=[
                        sample(
                            gates={
                                "landed": gate(failing=[red]),
                                "related": gate(failing=[red]),
                                "ci-changed": gate(failing=[red]),
                            }
                        )
                    ],
                )
            ]
        )
        self.assertEqual(result["status"], "pass", result["findings"])
        self.assertEqual(result["false_safe"], [])

    def test_a_missing_timing_row_is_not_a_measurement(self):
        for missing in ("selection_s", "run_s", "total_s"):
            with self.subTest(missing=missing):
                row = gate()
                del row[missing]
                result = gates.score([case(samples=[sample(gates={"landed": row})])])
                self.assertEqual(result["status"], "fail")
                self.assertIn("missing-timing", kinds(result))

    def test_a_missing_sample_is_not_a_measurement(self):
        result = gates.score([case(samples=[])])
        self.assertEqual(result["status"], "fail")
        self.assertIn("missing-sample", kinds(result))

    def test_a_case_without_a_sample_timing_is_refused(self):
        result = gates.score([case(samples=[sample(), {"order": [], "gates": {}}])])
        self.assertEqual(result["status"], "fail")
        self.assertIn("missing-gate", kinds(result))

    def test_a_malformed_control_receipt_judges_nothing(self):
        for missing in ("files", "exit", "failing"):
            with self.subTest(missing=missing):
                broken = control()
                del broken[missing]
                result = gates.score([case(control=broken, samples=[sample(gates={"landed": gate(selected=0)})])])
                self.assertEqual(result["status"], "fail")
                self.assertIn("malformed-control", kinds(result))
                self.assertEqual(result["false_safe"], [], "an unreadable control cannot make a gate false-safe")

    def test_a_gate_without_a_control_is_uncontrolled_never_safe(self):
        result = gates.score([case(control=None, samples=[sample(gates={"landed": gate(selected=0)})])])
        self.assertNotEqual(result["status"], "pass")
        self.assertEqual(result["false_safe"], [])
        self.assertIn("uncontrolled", kinds(result))

    def test_a_gate_that_named_no_file_while_the_whole_project_ran_is_an_anomaly_not_a_miss(self):
        result = gates.score([case(samples=[sample(gates={"landed": gate(selected=0, ran=1446, run_s=441.0)})])])
        self.assertEqual(result["status"], "pass", result["findings"])
        self.assertEqual([anomaly["gate"] for anomaly in result["anomalies"]], ["landed"])

    def test_a_fused_gate_may_withhold_its_selection_time_but_not_its_run_time(self):
        fused = gate(selection_s=None, selection_fused=True)
        self.assertEqual(gates.score([case(samples=[sample(gates={"related": fused})])])["status"], "pass")
        lying = gate(selection_s=None, selection_fused=False)
        result = gates.score([case(samples=[sample(gates={"related": lying})])])
        self.assertEqual(result["status"], "fail")
        self.assertIn("missing-timing", kinds(result))

    def test_a_control_red_that_did_not_reproduce_is_not_a_gate_miss(self):
        """A file that failed under the whole suite's load and passes alone is the host, not the change."""
        red = "plugins/fleet/test/flaky.test.ts"
        flaky = control(exit=1, failing=[red], reproduced={"files": 1, "ran": 1, "failing": [], "wall_s": 9.0, "cpu_s": 9.0, "exit": 0, "reran": True})
        result = gates.score([case(control=flaky, samples=[sample(gates={"landed": gate(selected=0, ran=0, run_s=0.0), "related": gate(selected=0), "ci-changed": gate(selected=0)})])])
        self.assertEqual(result["status"], "pass", result["findings"])
        self.assertEqual(result["false_safe"], [])

    def test_a_control_red_that_reproduced_is_still_a_gate_miss(self):
        red = "plugins/fleet/test/coordinator.test.ts"
        real = control(exit=1, failing=[red], reproduced={"files": 1, "ran": 1, "failing": [red], "wall_s": 9.0, "cpu_s": 9.0, "exit": 1, "reran": True})
        result = gates.score(
            [
                case(
                    control=real,
                    samples=[sample(gates={"landed": gate(selected=0, ran=0, run_s=0.0), "related": gate(failing=[red]), "ci-changed": gate(failing=[red])})],
                )
            ]
        )
        self.assertEqual(result["status"], "fail")
        self.assertEqual([finding["gate"] for finding in result["false_safe"]], ["landed"])

    def test_a_baseline_red_the_case_does_not_own_judges_no_gate(self):
        """`main` fails files on this host with nothing planted: a gate cannot be blamed for not running one of them."""
        red = "apps/tui/test/screen-help.test.ts"
        baseline = control(exit=1, failing=[red], reproduced={"files": 1, "ran": 1, "failing": [red], "wall_s": 9.0, "cpu_s": 9.0, "exit": 1, "reran": True}, attributed=[])
        result = gates.score([case(control=baseline, samples=[sample(gates={"landed": gate(selected=0, ran=0, run_s=0.0)})])])
        self.assertEqual(result["status"], "pass", result["findings"])
        self.assertEqual(result["false_safe"], [])

    def test_a_planted_fixture_that_did_not_fail_judges_nothing_and_says_so(self):
        fixture = "plugins/fleet/test/gate-red.test.ts"
        blind = control(exit=1, failing=[], reproduced={"files": 0, "ran": 0, "failing": [], "wall_s": 0.0, "cpu_s": 0.0, "exit": 0, "reran": False}, attributed=[])
        result = gates.score([case(control=blind, known_red=[fixture], samples=[sample()])])
        self.assertEqual(result["status"], "fail")
        self.assertIn("fixture-not-red", kinds(result))

    def test_every_gate_of_every_sample_is_judged(self):
        result = gates.score(
            [
                case(
                    name="config",
                    control=control(exit=1, failing=["tooling/quarantine/test/entries.test.ts"]),
                    samples=[
                        sample(gates={"related": gate(selected=1, failing=[])}),
                        sample(gates={"ci-changed": gate(selected=0, run_s=0.0, failing=[])}),
                    ],
                )
            ]
        )
        self.assertEqual(result["status"], "fail")
        # Both samples are judged, and every gate of each one: the fixture's other rows are false-safe too, since the
        # control's red file is in none of them.
        self.assertEqual(
            sorted(finding["gate"] for finding in result["false_safe"]),
            ["ci-changed", "ci-changed", "landed", "landed", "related", "related"],
        )


class HarnessTest(unittest.TestCase):
    def test_the_case_table_covers_the_five_answers_and_a_known_red(self):
        """The corpus the order asks for: a recorded module, a recorded config and global setup, cold/no map, a new file,
        and a known failing fixture — a case name for each, so a run that drops one is not the run that was asked for."""
        self.assertEqual(
            sorted(gates.CASES),
            ["cold-no-map", "config", "global-setup", "known-red", "module", "new-file"],
        )

    def test_every_case_names_the_change_it_plants(self):
        for name, entry in gates.CASES.items():
            with self.subTest(case=name):
                self.assertTrue(entry["kind"])
                self.assertTrue(entry["changed"] or entry["kind"].startswith("cold"))

    def test_the_worktree_guard_refuses_the_checkout_the_harness_lives_in(self):
        """Plants and record deletions only ever happen in the disposable worktree the caller named."""
        with self.assertRaises(gates.HarnessError):
            gates.require_disposable_worktree(gates.REPO, base="HEAD")

    def test_the_worktree_guard_refuses_a_folder_that_is_not_a_checkout(self):
        with self.assertRaises(gates.HarnessError):
            gates.require_disposable_worktree("/", base="HEAD")


if __name__ == "__main__":
    unittest.main()
