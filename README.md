# InvertX — Operating Systems Lab

InvertX is an Operating Systems lab project built in C for Ubuntu. It compares Plain, Priority Inheritance (PIP), and Priority Ceiling (PCP) scheduling using live timelines and charts to show how shared locks affect wait times, deadline misses, and deadlocks.

InvertX is a C project for Ubuntu. It compares fixed-priority scheduling, transitive Priority Inheritance (PIP), and original Priority Ceiling (PCP) on identical single-CPU workloads. A dispatcher chooses a runnable task at each logical CPU tick. Every task has a real POSIX thread, and workers take and release real POSIX mutexes. Lock admission and priority donation are implemented by the C dispatcher.

## Run the scheduler in Ubuntu or WSL Ubuntu

With GCC, Make, and Python 3 installed, open a terminal in this folder and run:

```sh
make demo
./invertx scenarios/deadlock.txt
make test
```

The first command compares all three scheduling modes on a workload where a medium-priority task delays an urgent task indirectly. The second uses two locks to demonstrate circular waiting. Each scenario prints three terminal timelines and writes `events.csv`. Running the next scenario replaces that CSV.

## What the experiments show

| Saved experiment | Plain | PIP | PCP |
| --- | ---: | ---: | ---: |
| Classic workload, Stabilization's lock wait | 12 ticks | 4 ticks | 4 ticks |
| Classic workload, total deadline misses | 1 | 0 | 0 |
| Opposite lock order, unfinished tasks | 2 | 2 | 0 |
| Seed 42 batch, workloads with a deadlock out of 100 | 5 | 4 | 0 |
| Seed 42 batch, workloads with a deadline miss out of 100 | 90 | 90 | 89 |

In the classic workload, priority inheritance lets the low-priority mutex owner finish its critical section ahead of a medium-priority task. In the opposite-order workload, both owners are already waiting on one another under Plain and PIP. PCP prevents the cycle by delaying the second task's first lock acquisition. In the seeded batch, deadline misses remain common across all three policies. Reducing lock contention helps some tasks meet their deadlines, and the workload's CPU demand and deadline choices still matter.

The saved evidence is in [the classic trace](dist/classic.csv), [the deadlock trace](dist/deadlock.csv), [per-task metrics](dist/task-metrics.csv), and [the seeded batch results](dist/stress.csv). See [the requirement-to-evidence table](#synopsis-requirements-and-evidence) for the corresponding source and tests.

## Complete synopsis workflow

```sh
make test
make lab SCENARIO=scenarios/classic.csv COUNT=100 SEED=42
```

For the same workflow with actual Linux FIFO scheduling attributes, use `sudo make lab SCENARIO=scenarios/classic.csv COUNT=100 SEED=42 SCHED_FLAGS=--fifo` in an Ubuntu setup with real-time permissions. Both runs use logical CPU ticks to make timing comparisons repeatable.

`make lab` runs the selected scenario under all three protocols, prints the side-by-side Gantt view, runs the randomized batch, and generates the following outputs:

| Output | Contents |
| --- | --- |
| `events.csv` | Chronological state, lock, priority, inversion, chain, and deadline events for the selected task set |
| `stress-events.csv` | The same events for each seed, case, and protocol in the randomized batch |
| `stress.csv` | Terminal harness outcomes by case and protocol |
| `report/stress.csv` | The corresponding report reconstructed from the raw stress events |
| `report/task-metrics.csv` | CPU ticks, waits, response time, and outcome for each task in the selected trace |
| `report/results.png` | Maximum completed wait, deadline misses, and contention versus task count |

Every event is timestamped in logical ticks. For an ended or censored interval, its start is the event tick minus its duration.

## Run it in Ubuntu

Open Ubuntu, change to the project directory, and run:

```sh
make test
make demo
./invertx scenarios/nested.txt
./invertx scenarios/parallel.txt
./invertx scenarios/deadlock.txt
make dashboard
```

On a fresh Ubuntu installation, install `build-essential` and `python3-matplotlib`. GCC and matplotlib are the build and chart dependencies. Every scenario command writes `events.csv` in the current directory. The terminal presents all three ASCII timelines in adjacent columns. The dashboard exporter writes the four scenario traces, per-task metrics, a 100-case stress CSV, and a chart comparing wait times, deadline misses, and contention. Open `dist/index.html` to see the results, or use **Load C trace** to inspect the CSV from an edited scenario.

## Run your own workload in the browser

In Ubuntu, open this project folder and run `make serve`. Open [the local InvertX dashboard](http://localhost:8765/) and keep the Ubuntu terminal running.

Enter your tasks in **Task configuration**, or choose a seed and case number and click **Generate tasks**. Click **Watch live** to see scheduling events as the C process runs, or **Run instantly** to receive the same results without pacing. Choose a scenario and click **Load into editor** to fill the editable task configuration from its scenario file. After a run, **Download input** saves the exact workload and **Download trace** saves the matching CSV. Each request uses a separate temporary directory, and the dashboard displays and downloads the CSV from that run. Under **Stress test**, enter the number of cases and a seed to run a new batch and download its CSV. The pre-generated charts and traces can still be opened for comparison.

Live observation uses the same scheduler and CSV schema. It adds a short viewing delay between executed CPU ticks. The reported timings are logical ticks.

## Scenario file and replay

In plain text, use one task per line: `Name Priority Release Period Steps...`. Larger priority numbers are more urgent. A bare number is a CPU burst in ticks, `+N` locks resource N, and `-N` unlocks it. Unwind nested locks from innermost to outermost. Tasks can acquire locks in different orders to demonstrate deadlock. In CSV use the header `name,priority,release,period,steps` and keep the steps field space-separated. See `scenarios/classic.csv`.

```sh
./invertx --stress 100 42
./invertx --case 42 17 > replay.txt
./invertx replay.txt
```

The first command runs 100 indexed task sets with seed 42. The second regenerates one exact task set from that sequence. Replay is deterministic on the same Ubuntu C library. The stress export includes the seed, case number, and outcomes for each mode.

## Synopsis requirements and evidence

| Requirement | Where to verify it |
| --- | --- |
| Fixed-priority scheduling with configurable priorities, periods and CPU bursts | Task inputs in `scenarios/`; releases, dispatches, and preemptions in `events.csv` |
| One POSIX worker per task, actual mutexes, and native Linux FIFO scheduling | `scheduler.c`; the privileged `make lab SCHED_FLAGS=--fifo` workflow |
| Plain, transitive inheritance, and priority ceiling admission | The three terminal results, `priority` events, and PCP-only `ceiling` records |
| Inversion and chains, including who blocked whom and for how long | `inversion` and `chain` start records, paired end or censored records, and `ready` records for total completed waits |
| Nested requests and simultaneous contention on multiple resources | `scenarios/nested.txt`, `scenarios/parallel.txt`, and the regression tests |
| CSV state and lock logs, ASCII timelines, and three matplotlib plots | `events.csv`, terminal Gantt output, and `report/results.png`; all use the recorded events |
| Generated task sets, reproducible files, and per-mode aggregates | `--case` replay, `stress-events.csv`, `stress.csv`, and `report/stress.csv` |
| Per-task timing and deadline classification | `report/task-metrics.csv`; the terminal also gives on-time job and miss counts |
| Build and verification in Ubuntu | GCC and Make, `make test`, and `make tsan` |

The browser is a front end for the Ubuntu scheduler. The ordinary browser run uses the deterministic dispatcher without privileged scheduling attributes. The FIFO terminal command applies the actual Linux scheduling policy to worker threads. Both measure the simulated single CPU in logical ticks.

## Measure and verify

- `make test` verifies known wait bounds, chain duration, overlapping waits on distinct resources, deadlock handling, replay, and invalid input handling.
- `make tsan` builds the same source with GCC ThreadSanitizer, then exercises the simultaneous-inversion scenario and randomized stress cases. If WSL reports an unexpected memory mapping, use `make tsan TSAN_RUNNER="setarch x86_64 -R"` on an x86-64 system to apply the workaround to the two test processes.
- `sudo ./invertx scenarios/classic.txt --fifo` creates the worker threads with Linux `SCHED_FIFO` priorities and applies runtime boosts and restorations. The flag requires Linux real-time scheduling permissions. The gate still controls the single logical CPU and yields comparable traces.
- A tick records one simulated CPU unit. Locks and context switches take zero logical ticks. Each task releases one job and uses its period as its relative deadline.
- The event trace distinguishes completed waits from waits still open when a deadlock is detected. Unfinished jobs count as deadline failures in a deadlocked run. A completed wait metric uses only waits that resolved. Compare deadlock counts alongside it.
- The two-lock preset can demonstrate overlapping inversion edges under Plain and PIP. PCP applies its system-ceiling rule before admission, so its contention trace can take a different route on the same workload.

## Three-minute teammate or teacher walkthrough

1. In Ubuntu, run `make serve` from the project folder. Open [Workload Lab](http://localhost:8765/#lab). Choose **Classic priority inversion** and click **Load into editor** to show the inputs. Telemetry holds resource 1, Stabilization needs it, and Mapping can interrupt Telemetry under Plain scheduling.
2. Click **Watch live**. Show the lock request and the effective-priority change under PIP. In **Experiment results**, compare the classic workload's waits (12, 4, and 4 ticks) and deadline misses (1, 0, and 0). Open **Ubuntu terminal output** to show the C program's result.
3. In Mapping's task card, change **Ticks** from 8 to 12 and click **Run instantly**. Predict 16 ticks of waiting under Plain and 4 each under PIP and PCP, then open **View wait chart** to check.
4. Choose **Circular lock requests**, click **Load into editor**, and run it. Plain and PIP deadlock in that workload. Both tasks finish under PCP. Open **Under contention** and click **Run stress test** to see how often problems occur across a batch. Open **View batch charts** to see the plots from the selected batch.

The formal experiment uses exclusive mutexes and one-shot jobs. Multi-hyperperiod releases, an ncurses live view, reader–writer locking, and a physical embedded port are research extensions listed in the synopsis.
