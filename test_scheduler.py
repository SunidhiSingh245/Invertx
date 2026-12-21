import csv
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.cwd = Path(directory.name)
        self.binary = ROOT / "invertx"

    def run_cli(self, *arguments, success=True):
        result = subprocess.run([self.binary, *arguments], cwd=self.cwd,
                                capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stdout

    def rows(self, filename):
        with (self.cwd / filename).open(newline="") as file:
            return list(csv.DictReader(file))

    def scenario(self, name):
        self.run_cli(ROOT / "scenarios" / (name + ".txt"))
        return self.rows("events.csv")

    def test_classic_bounds(self):
        rows = self.scenario("classic")
        for mode, wait in {"Plain": 12, "PIP": 4, "PCP": 4}.items():
            events = [r for r in rows if r["mode"] == mode]
            self.assertEqual(max(int(r["duration"]) for r in events if r["event"] == "ready"), wait)
            self.assertEqual(sum(r["event"] == "deadline_miss" for r in events), mode == "Plain")
            self.assertTrue(any(r["event"] == "inversion_end" for r in events))

    def test_nested_chain_duration(self):
        rows = self.scenario("nested")
        self.assertEqual({r["mode"] for r in rows if r["event"] == "chain_end"}, {"Plain", "PIP"})
        self.assertTrue(any(r["event"] == "chain_end" and int(r["duration"]) > 0 for r in rows))

    def test_overlapping_inversions(self):
        rows = self.scenario("parallel")
        for mode in ("Plain", "PIP"):
            events = [r for r in rows if r["mode"] == mode and r["event"] == "inversion_end"]
            self.assertEqual({r["resource"] for r in events}, {"1", "2"})
            end = [int(r["tick"]) for r in events]
            start = [int(r["tick"]) - int(r["duration"]) for r in events]
            self.assertLess(max(start), min(end))
        self.assertFalse(any(r["event"] == "deadlock" for r in rows))

    def test_deadlock_is_censored_and_pcp_finishes(self):
        rows = self.scenario("deadlock")
        self.assertEqual({r["mode"] for r in rows if r["event"] == "deadlock"}, {"Plain", "PIP"})
        self.assertEqual(sum(r["event"] == "wait_censored" for r in rows), 4)
        self.assertEqual(sum(r["event"] == "finish" and r["mode"] == "PCP" for r in rows), 2)

    def test_stress_case_replays(self):
        self.run_cli("--stress", "24", "42")
        summary = [row for row in self.rows("stress.csv") if row["case"] == "17"]
        path = self.cwd / "replay.txt"
        path.write_text(self.run_cli("--case", "42", "17"), encoding="ascii")
        self.run_cli(path)
        rows = self.rows("events.csv")
        for expected in summary:
            events = [r for r in rows if r["mode"] == expected["mode"]]
            wait = max((int(r["duration"]) for r in events if r["event"] == "ready"), default=0)
            self.assertEqual(wait, int(expected["max_block"]))
            self.assertEqual(sum(r["event"] in ("deadline_miss", "unfinished") for r in events),
                             int(expected["misses"]))
            self.assertEqual(sum(r["event"] == "chain" for r in events), int(expected["chain_events"]))

    def test_csv_configuration_matches_text(self):
        expected = self.scenario("classic")
        self.run_cli(ROOT / "scenarios" / "classic.csv")
        self.assertEqual(self.rows("events.csv"), expected)

    def test_stress_report_matches_raw_events(self):
        from export import aggregate

        self.run_cli("--stress", "16", "73")
        derived = aggregate(self.cwd / "stress-events.csv")
        native = self.rows("stress.csv")
        self.assertEqual([{key: str(value) for key, value in row.items()} for row in derived], native)


    def test_ceiling_table_and_requests_match_the_workload(self):
        rows = self.scenario("classic")
        self.assertEqual([(r["mode"], r["resource"], r["duration"])
                          for r in rows if r["event"] == "ceiling"], [("PCP", "1", "30")])
        for mode in ("Plain", "PIP", "PCP"):
            requests = [r["task"] for r in rows if r["mode"] == mode and r["event"] == "lock_request"]
            self.assertCountEqual(requests, ["Telemetry", "Stabilization"])

    def test_pcp_single_inversion_episode_in_seeded_batch(self):
        self.run_cli("--stress", "100", "42")
        active = set()
        seen = set()
        for row in self.rows("stress-events.csv"):
            if row["mode"] != "PCP":
                continue
            self.assertNotEqual(row["event"], "deadlock")
            task = (row["case"], row["task"])
            if row["event"] == "ready":
                active.discard(task)
            elif row["event"] == "inversion" and task not in active:
                self.assertNotIn(task, seen)
                seen.add(task)
                active.add(task)
        self.assertTrue(seen)

    def test_gantt_uses_run_and_idle_events(self):
        path = self.cwd / "idle.txt"
        path.write_text("Task 10 3 10 2\n", encoding="ascii")
        terminal = self.run_cli(path)
        self.assertEqual(terminal.count("...AA"), 3)
        for mode in ("Plain", "PIP", "PCP"):
            rows = [row for row in self.rows("events.csv") if row["mode"] == mode]
            self.assertEqual([(r["tick"], r["duration"]) for r in rows if r["event"] == "idle"], [("0", "3")])
            self.assertEqual([r["tick"] for r in rows if r["event"] == "run"], ["3", "4"])


    def test_invalid_task_is_rejected(self):
        path = self.cwd / "invalid.txt"
        path.write_text("Task 10 0 6 +1 2 -2\n", encoding="ascii")
        self.run_cli(path, success=False)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--tsan"]:
        runner = sys.argv[2:]
        binary = ROOT / "invertx-tsan"
        with tempfile.TemporaryDirectory(prefix="invertx-tsan-") as work:
            subprocess.run([*runner, binary, ROOT / "scenarios" / "parallel.txt"], cwd=work, check=True)
            subprocess.run([*runner, binary, "--stress", "32", "42"], cwd=work, check=True)
    else:
        unittest.main()
