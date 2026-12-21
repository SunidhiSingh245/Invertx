import argparse
import csv
import json
import shutil
import subprocess
from collections import defaultdict
from itertools import groupby
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
MODES = ["Plain", "PIP", "PCP"]
TERMINAL = {"finish", "deadline_miss", "unfinished"}
SCENARIOS = {
    "classic": "Mapping preempts the lock owner while Stabilization waits for the sensor bus.",
    "nested": "Stabilization waits for Sensors, which can itself be waiting for Telemetry.",
    "parallel": "High-priority tasks contend for distinct resources held by two lower-priority tasks.",
    "deadlock": "Two tasks acquire the same resources in opposite order.",
}


def csv_rows(path):
    with path.open(newline="") as file:
        return list(csv.DictReader(file))


def task_metrics(path, scenarios):
    with path.open("w", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(["scenario", "mode", "task", "cpu_ticks", "resolved_wait_ticks",
                         "unresolved_wait_ticks_at_stop", "response_ticks", "outcome"])
        for scenario, trace in scenarios.items():
            tasks = defaultdict(list)
            for row in trace["rows"]:
                if row["task"]:
                    tasks[row["mode"], row["task"]].append(row)
            for (mode, task), events in tasks.items():
                terminal = next(row for row in events if row["event"] in TERMINAL)
                writer.writerow([scenario, mode, task, sum(r["event"] == "run" for r in events),
                                 sum(int(r["duration"]) for r in events if r["event"] == "ready"),
                                 sum(int(r["duration"]) for r in events if r["event"] == "wait_censored"),
                                 terminal["duration"], terminal["event"]])


def longest_wait(events):
    return max((int(row["duration"]) for row in events if row["event"] == "ready"), default=0)


def aggregate(path):
    report = []
    with path.open(newline="") as file:
        rows = csv.DictReader(file)
        key = lambda row: (row["seed"], row["case"], row["mode"])
        for (seed, case, mode), block in groupby(rows, key):
            events = list(block)
            report.append({
                "seed": int(seed),
                "case": int(case),
                "tasks": sum(row["event"] == "release" for row in events),
                "mode": mode,
                "max_block": longest_wait(events),
                "misses": sum(row["event"] in ("deadline_miss", "unfinished") for row in events),
                "chain_events": sum(row["event"] == "chain" for row in events),
                "deadlock": int(any(row["event"] == "deadlock" for row in events)),
            })
    if not report:
        raise ValueError("Stress trace contains no cases")
    return report


def write_stress(path, rows):
    with path.open("w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def charts(path, selected, grouped):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    palette = ["#a84d2b", "#bf8c51", "#5d6844"]
    figure, axes = plt.subplots(1, 3, figsize=(13, 4.3), layout="constrained")
    axes[0].bar(MODES, [longest_wait(r for r in selected if r["mode"] == mode)
                       for mode in MODES], color=palette)
    axes[0].set(title="Selected scenario", ylabel="Max resolved wait (ticks)")
    axes[1].bar(MODES, [sum(r["misses"] for r in grouped[mode]) for mode in MODES], color=palette)
    axes[1].set(title="Randomized scenarios", ylabel="Total missed deadlines")
    for mode, color in zip(MODES, palette):
        by_size = defaultdict(list)
        for row in grouped[mode]:
            by_size[row["tasks"]].append(row["max_block"])
        sizes = sorted(by_size)
        axes[2].plot(sizes, [sum(by_size[n])/len(by_size[n]) for n in sizes],
                     marker="o", color=color, label=mode)
    axes[2].set(title="Contention by task count", xlabel="Tasks", ylabel="Mean max resolved wait (ticks)")
    axes[2].legend()
    figure.savefig(path, dpi=155, facecolor="#f7f1e6")
    plt.close(figure)


def make_reports(out, scenarios, stress_events):
    out.mkdir(parents=True, exist_ok=True)
    task_metrics(out / "task-metrics.csv", scenarios)
    stress = aggregate(stress_events)
    write_stress(out / "stress.csv", stress)
    grouped = {mode: [row for row in stress if row["mode"] == mode] for mode in MODES}
    charts(out / "results.png", next(iter(scenarios.values()))["rows"], grouped)
    return {
        "count": len(grouped["Plain"]),
        "seed": stress[0]["seed"],
        "misses": {m: sum(row["misses"] > 0 for row in grouped[m]) for m in MODES},
        "chains": {m: sum(row["chain_events"] > 0 for row in grouped[m]) for m in MODES},
        "deadlocks": {m: sum(row["deadlock"] for row in grouped[m]) for m in MODES},
    }


def dashboard():
    scenarios = {}
    for name, description in SCENARIOS.items():
        source = ROOT / "scenarios" / f"{name}.txt"
        subprocess.run(["./invertx", source], cwd=ROOT, check=True)
        shutil.copyfile(ROOT / "events.csv", DIST / f"{name}.csv")
        scenarios[name] = {
            "description": description,
            "workload": source.read_text(encoding="ascii"),
            "rows": csv_rows(DIST / f"{name}.csv"),
        }
    subprocess.run(["./invertx", "--stress", "100", "42"], cwd=ROOT, check=True)
    stress = make_reports(DIST, scenarios, ROOT / "stress-events.csv")
    (DIST / "data.js").write_text(
        "window.INVERTX = " + json.dumps({"scenarios": scenarios, "stress": stress}) + ";\n",
        encoding="utf-8",
    )


def main():
    parser = argparse.ArgumentParser(description="Build InvertX metrics and plots from C event traces")
    parser.add_argument("--events", type=Path, help="scenario CSV from the C scheduler")
    parser.add_argument("--stress-events", type=Path, default=Path("stress-events.csv"))
    parser.add_argument("--out", type=Path, default=Path("report"))
    args = parser.parse_args()
    if args.events is None:
        dashboard()
    else:
        scenarios = {args.events.stem: {"rows": csv_rows(args.events)}}
        make_reports(args.out, scenarios, args.stress_events)
        print(f"Charts and metrics written to {args.out}")


if __name__ == "__main__":
    main()
