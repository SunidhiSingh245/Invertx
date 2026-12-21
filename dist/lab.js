"use strict";

const modes = ["Plain", "PIP", "PCP"];
const fields = ["mode", "tick", "event", "task", "resource", "blocker", "duration"];
const byId = (id) => document.getElementById(id);
const scenario = byId("scenario");
const status = byId("status");

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function timelineRow(label) {
  const row = element("div", undefined, "timeline-row");
  row.append(element("b", label));
  return row;
}

function explainRun(rows, summaries) {
  const deadlocks = summaries.filter(({deadlock}) => deadlock).map(({mode}) => mode);
  const outcome = byId("finding-outcome");
  if (deadlocks.length) {
    const completed = summaries.filter(({deadlock}) => !deadlock).map(({mode}) => mode);
    outcome.textContent = deadlocks.join(" and ") + " deadlocked."
      + (completed.length ? " All tasks finished under " + completed.join(" and ") + "." : "")
      + " The wait chart counts waits that ended before each run stopped.";
  } else {
    outcome.textContent = "Longest completed waits were " +
      summaries.map(({mode, maximum}) => mode + " " + maximum + " ticks").join(", ") + ". "
      + "Missed deadlines were " + summaries.map(({mode, misses}) => mode + " " + misses).join(", ") + ".";
  }

  const evidence = byId("finding-events");
  const wait = rows.find((row) => row.mode === "Plain" && row.event === "inversion");
  const pipWait = wait && rows.find((row) => row.mode === "PIP" && row.event === "inversion"
    && row.task === wait.task && row.blocker === wait.blocker && row.resource === wait.resource);
  const boost = pipWait && rows.find((row) => row.mode === "PIP" && row.event === "priority"
    && row.task === pipWait.blocker && row.tick === pipWait.tick);
  evidence.hidden = !wait;
  if (wait) {
    evidence.textContent = "In Plain, " + wait.task + " waited for " + wait.blocker +
      " on resource " + wait.resource + " at tick " + wait.tick + ".";
    if (boost) evidence.textContent += " In PIP, " + boost.task + " moved to effective priority "
      + boost.duration + " at tick " + boost.tick + ".";
  }
}

function renderTimeline(timeline, taskNames, comparisons, horizon) {
  const pageSize = 60;
  const previous = byId("timeline-prev");
  const next = byId("timeline-next");
  let start = 0;
  byId("timeline-controls").hidden = horizon <= pageSize;

  function paint() {
    const end = Math.min(horizon, start + pageSize);
    timeline.replaceChildren();
    const axis = timelineRow("Tick");
    for (let tick = start; tick < end; tick++) axis.append(element("span", tick, "tick axis"));
    timeline.append(axis);

    for (const {mode, executions, idle} of comparisons) {
      const row = timelineRow(mode);
      for (let tick = start; tick < end; tick++) {
        const name = executions.get(tick);
        const index = taskNames.indexOf(name);
        const isIdle = idle.some((event) => tick >= Number(event.tick) &&
          tick < Number(event.tick) + Number(event.duration));
        const cell = element("span", name ? String.fromCharCode(65 + index) : isIdle ? "·" : "—",
          "tick" + (name ? " tone" + index % 5 : ""));
        cell.title = "Tick " + tick + " · " + (name || (isIdle ? "Idle" : "No execution"));
        row.append(cell);
      }
      timeline.append(row);
    }
    byId("timeline-range").textContent = "Ticks " + start + "–" + (end - 1);
    previous.disabled = start === 0;
    next.disabled = end === horizon;
  }
  previous.onclick = () => { start -= pageSize; paint(); };
  next.onclick = () => { start += pageSize; paint(); };
  paint();
}

function setWorkloadDownload(text, filename = "workload.txt") {
  const link = byId("download-workload");
  if (link.href.startsWith("blob:")) URL.revokeObjectURL(link.href);
  link.hidden = !text;
  if (text) {
    link.href = URL.createObjectURL(new Blob([text], {type: "text/plain"}));
    link.download = filename;
  } else {
    link.removeAttribute("href");
  }
}

function render(rows, description) {
  byId("download").hidden = false;
  byId("run-results").hidden = false;
  showWaitChart(rows);
  byId("console-details").hidden = true;
  byId("description").textContent = description;
  const taskNames = [...new Set(rows.filter((row) => row.event === "release").map((row) => row.task))];
  const metrics = byId("metrics");
  const timeline = byId("timeline");
  const legend = byId("legend");
  metrics.replaceChildren();
  timeline.replaceChildren();
  legend.replaceChildren();

  const comparisons = modes.map((mode) => {
    const events = rows.filter((row) => row.mode === mode);
    const executions = new Map(events.filter((row) => row.event === "run").map((row) => [Number(row.tick), row.task]));
    const idle = events.filter((row) => row.event === "idle");
    return {mode, events, executions, idle};
  });
  const horizon = rows.reduce((end, row) => Math.max(end, Number(row.tick) + (row.event === "run" ? 1 : 0)), 0);
  renderTimeline(timeline, taskNames, comparisons, horizon);

  const summaries = [];
  for (const {mode, events} of comparisons) {
    const resolved = events.filter((row) => row.event === "ready");
    const maximum = resolved.reduce((max, row) => Math.max(max, Number(row.duration)), 0);
    const deadlock = events.find((row) => row.event === "deadlock");
    const unfinished = deadlock ? events.filter((row) => row.event === "release").length -
      events.filter((row) => ["finish", "deadline_miss"].includes(row.event)).length : 0;
    const misses = events.filter((row) => row.event === "deadline_miss").length + unfinished;

    summaries.push({mode, maximum, misses, deadlock});
    const metric = element("article", undefined, "metric");
    metric.append(element("h3", mode), element("strong", maximum + " ticks"),
      element("span", "Longest resolved wait"), element("span", misses + (misses === 1 ? " missed deadline" : " missed deadlines")),
      element("span", deadlock ? "Deadlock at tick " + deadlock.tick : "All tasks finished"));
    metrics.append(metric);

  }

  explainRun(rows, summaries);
  taskNames.forEach((name, index) => {
    const item = element("span");
    item.append(element("i", undefined, "tone" + index % 5),
      document.createTextNode(String.fromCharCode(65 + index) + " " + name));
    legend.append(item);
  });

  const events = byId("events");
  events.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const row of rows.filter((item) => item.event !== "run").slice(0, 500)) {
    const tr = element("tr");
    for (const key of fields) tr.append(element("td", row[key]));
    fragment.append(tr);
  }
  events.append(fragment);
}

function loadPreset() {
  if (!scenario.value || scenario.value === "custom") return;
  const data = window.INVERTX.scenarios[scenario.value];
  status.textContent = "";
  byId("download").href = scenario.value + ".csv";
  byId("download").download = scenario.value + ".csv";
  byId("live-experiment").hidden = true;
  render(data.rows, data.description);
  setWorkloadDownload(data.workload, scenario.value + ".txt");
}

function parseCsv(csv) {
  const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (lines.shift() !== fields.join(",")) throw new Error("Choose an events.csv exported by InvertX.");
  const rows = lines.map((line) => {
    const values = line.split(",");
    if (values.length !== fields.length || !modes.includes(values[0]) ||
      [1, 4, 6].some((index) => !/^\d+$/.test(values[index]))) throw new Error("The trace contains an invalid row.");
    return Object.fromEntries(fields.map((name, index) => [name, values[index]]));
  });
  if (modes.some((mode) => !rows.some((row) => row.mode === mode && row.event === "release"))) {
    throw new Error("The trace must include all three modes.");
  }
  return rows;
}

let objectUrl;
byId("import").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 10_000_000) throw new Error("Choose a trace smaller than 10 MB.");
    const rows = parseCsv(await file.text());
    if (!scenario.querySelector('[value="custom"]')) scenario.add(new Option("Imported C trace", "custom"));
    scenario.value = "custom";
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    byId("download").href = objectUrl;
    byId("download").download = file.name;
    status.textContent = "";
    render(rows, "Loaded " + file.name);
    setWorkloadDownload(null);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    event.target.value = "";
  }
});

if (window.INVERTX) {
  scenario.addEventListener("change", (event) => {
    if (!event.target.value) return;
    event.target.querySelector('[value="custom"]')?.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
    loadPreset();
  });
} else {
  status.textContent = "Run make dashboard to generate the C traces.";
}

let stress;
const stressMetric = byId("stress-metric");

function renderStress() {
  const bars = byId("stress-bars");
  bars.replaceChildren();
  for (const mode of modes) {
    const value = 100 * stress[stressMetric.value][mode] / stress.count;
    const bar = element("div", undefined, "stress-value");
    bar.append(element("span", mode), element("b", value.toFixed(1) + "%"));
    bars.append(bar);
  }
}

function showStressResult(csv, label) {
  const rows = csv.trim().split(/\r?\n/).slice(1).map((line) => line.split(","));
  const aggregate = (field) => Object.fromEntries(modes.map((mode) =>
    [mode, rows.filter((row) => row[3] === mode && Number(row[field]) > 0).length]));
  stress = {
    count: rows.length / modes.length, seed: Number(rows[0][0]),
    misses: aggregate(5), chains: aggregate(6), deadlocks: aggregate(7),
  };
  byId("stress-caption").textContent = label + " · " + stress.count + " cases · seed " + stress.seed;
  byId("batch-finding").textContent = "Deadlocked workloads: " +
    modes.map((mode) => mode + " " + stress.deadlocks[mode] + "/" + stress.count).join(", ") +
    ". Deadline misses and deadlocks measure different outcomes.";
  const link = byId("stress-download");
  if (link.href.startsWith("blob:")) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(new Blob([csv], {type: "text/csv"}));
  renderStress();
  showStressCharts(rows);
  byId("stress-results").hidden = false;
}

stressMetric.addEventListener("change", renderStress);
byId("stress-form").addEventListener("submit", (event) => {
  event.preventDefault();
  perform(event.submitter, byId("stress-status"), async () => {
    const {csv} = await request("stress", {
      count: byId("stress-count").valueAsNumber,
      seed: byId("stress-seed").valueAsNumber,
    });
    showStressResult(csv, "Latest stress run");
    return "Stress test complete.";
  });
});

byId("load-saved-stress").addEventListener("click", (event) => {
  perform(event.currentTarget, byId("stress-status"), async () => {
    const response = await fetch("stress.csv");
    if (!response.ok) throw new Error("Saved batch unavailable.");
    showStressResult(await response.text(), "Saved batch");
    return "Saved batch loaded.";
  });
});

async function openRequest(action, data) {
  if (!["localhost", "127.0.0.1"].includes(location.hostname)) {
    throw new Error("Start make serve in Ubuntu and open http://localhost:8765/ to run live workloads.");
  }
  let response;
  try {
    response = await fetch("/api/" + action, {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
    });
  } catch {
    throw new Error("The Ubuntu scheduler server is unavailable. Start it with make serve.");
  }
  if (!response.ok) {
    const result = await response.json();
    throw new Error(result.error);
  }
  return response;
}

async function request(action, data) {
  return (await openRequest(action, data)).json();
}

async function perform(button, message, action) {
  button.disabled = true;
  message.textContent = "Running in Ubuntu…";
  try {
    message.textContent = await action();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

byId("generate").addEventListener("click", (event) => {
  perform(event.currentTarget, byId("live-status"), async () => {
    const result = await request("generate", {seed: byId("seed").valueAsNumber, case: byId("case").valueAsNumber});
    loadEditorWorkload(result.scenario);
    return "Tasks generated. Edit them or run them as written.";
  });
});

byId("load-preset").addEventListener("click", () => {
  const select = byId("workload-preset");
  const preset = window.INVERTX?.scenarios[select.value];
  if (!preset?.workload) {
    byId("live-status").textContent = "Scenario inputs are unavailable. Rebuild the dashboard with make dashboard.";
    return;
  }
  loadEditorWorkload(preset.workload);
  byId("live-status").textContent = select.selectedOptions[0].textContent + " loaded. Edit it or click Watch live.";
});

function eventText(row) {
  const {task, resource, blocker, duration} = row;
  switch (row.event) {
    case "dispatch": return task + " takes the CPU";
    case "preempt": return task + " gives up the CPU";
    case "lock": return task + " acquires resource " + resource;
    case "unlock": return task + " releases resource " + resource;
    case "block": return task + " waits for " + blocker + " on resource " + resource;
    case "ready": return task + " is ready after waiting " + duration + " ticks";
    case "priority": return task + " changes effective priority to " + duration;
    case "chain": return task + " is blocked behind a chain of tasks";
    case "finish": return task + " finishes on time";
    case "deadline_miss": return task + " finishes after its deadline";
    case "deadlock": return "Deadlock detected";
    case "unfinished": return task + " cannot finish";
    default: return row.event;
  }
}

function createMachineView() {
  let cpu = "";
  const locks = new Map();
  const waiting = new Map();
  function paint() {
    byId("live-cpu").textContent = cpu || "Idle";
    byId("live-locks").replaceChildren(...(locks.size
      ? [...locks].map(([resource, task]) => element("li", "R" + resource + " · " + task))
      : [element("li", "None")]));
    byId("live-waits").replaceChildren(...(waiting.size
      ? [...waiting].map(([task, resource]) => element("li", task + " · R" + resource))
      : [element("li", "None")]));
  }
  return {
    reset() {
      cpu = "";
      locks.clear();
      waiting.clear();
      paint();
    },
    finish() {
      cpu = "";
      paint();
    },
    update({task, resource, event}) {
      if (event === "dispatch") cpu = task;
      if (["preempt", "block", "finish", "deadline_miss", "unfinished"].includes(event) && cpu === task) cpu = "";
      if (event === "lock") locks.set(resource, task);
      if (event === "unlock") locks.delete(resource);
      if (event === "block") waiting.set(task, resource);
      if (event === "ready" || event === "lock") waiting.delete(task);
      paint();
    },
  };
}

async function watchWorkload(data) {
  const panel = byId("live-experiment");
  const current = byId("live-current");
  const events = byId("live-events");
  const indicators = panel.querySelectorAll("[data-mode]");
  const machine = createMachineView();
  machine.reset();
  panel.hidden = false;
  events.replaceChildren();
  indicators.forEach((indicator) => indicator.removeAttribute("aria-current"));
  current.textContent = "Starting C scheduler…";
  panel.scrollIntoView({block: "nearest"});

  const response = await openRequest("observe", data);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) throw new Error("The scheduler disconnected before returning a result.");
      pending += value;
      let boundary;
      while ((boundary = pending.indexOf("\n")) >= 0) {
        const message = JSON.parse(pending.slice(0, boundary));
        pending = pending.slice(boundary + 1);
        if (message.type === "error") throw new Error(message.error);
        if (message.type === "complete") {
          machine.finish();
          current.textContent = "All three runs complete.";
          return message;
        }
        if (message.type === "mode") {
          indicators.forEach((indicator) => {
            indicator.setAttribute("aria-current", String(indicator.dataset.mode === message.mode));
          });
          machine.reset();
          current.textContent = "Running " + message.mode;
          continue;
        }
        const row = message.row;
        machine.update(row);
        const entry = element("li");
        entry.append(element("time", row.mode + " · " + row.tick), element("span", eventText(row)));
        events.prepend(entry);
        if (events.children.length > 7) events.lastElementChild.remove();
        current.textContent = "Tick " + row.tick + " · " + eventText(row);
      }
    }
  } catch (error) {
    current.textContent = "Live run interrupted.";
    throw error;
  } finally {
    await reader.cancel();
  }
}

byId("workload-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const controls = form.querySelectorAll("button");
  if (event.submitter.disabled || byId("generate").disabled) return;
  const watch = event.submitter.value === "observe";
  const activeControls = [...controls].filter((button) => !button.disabled);
  activeControls.forEach((button) => { if (button !== event.submitter) button.disabled = true; });
  perform(event.submitter, byId("live-status"), async () => {
    try {
      const data = {scenario: editorWorkload()};
      byId("run-results").hidden = true;
      byId("download").hidden = true;
      setWorkloadDownload(null);
      if (!watch) byId("live-experiment").hidden = true;
      const {csv, terminal} = watch ? await watchWorkload(data) : await request("run", data);
      const rows = parseCsv(csv);
      scenario.value = "";
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(new Blob([csv], {type: "text/csv"}));
      byId("download").href = objectUrl;
      byId("download").download = "events.csv";
      render(rows, "Result from the C scheduler in Ubuntu.");
      setWorkloadDownload(data.scenario, /^\s*name,priority,release,period,steps/m.test(data.scenario) ? "workload.csv" : "workload.txt");
      byId("terminal").textContent = terminal;
      byId("console-details").hidden = false;
      return "Workload complete.";
    } finally {
      activeControls.forEach((button) => { if (button !== event.submitter) button.disabled = false; });
    }
  });
});
