"use strict";

const taskCards = document.getElementById("task-cards");
const taskEditor = document.getElementById("task-editor");
const textEditor = document.getElementById("text-editor");
const textMode = document.getElementById("text-mode");
const workloadText = document.getElementById("workload");
const addTaskButton = document.getElementById("add-task");

const stepNames = {cpu: "CPU work", lock: "Lock", unlock: "Unlock"};
let nextTask = 1;

function editorElement(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function editorButton(label, className) {
  const button = editorElement("button", label, className);
  button.type = "button";
  return button;
}

function field(name, value, min, max) {
  const label = editorElement("label", name);
  const input = editorElement("input");
  input.value = value;
  input.required = true;
  if (min !== undefined) {
    input.type = "number";
    input.min = min;
    input.max = max;
    input.step = 1;
  } else {
    input.maxLength = 39;
    input.pattern = "[A-Za-z0-9_\\-]+";
    input.title = "Use letters, numbers, hyphens, or underscores.";
  }
  label.append(input);
  return label;
}

function addStep(container, kind, amount) {
  const row = editorElement("div", "", "task-step");
  const operation = editorElement("select");
  operation.setAttribute("aria-label", "Step type");
  for (const [value, label] of Object.entries(stepNames)) {
    operation.add(new Option(label, value));
  }
  operation.value = kind;
  const quantity = field("Ticks", amount, 1, 1000);
  function updateStep() {
    const isCpu = operation.value === "cpu";
    quantity.firstChild.textContent = isCpu ? "Ticks" : "Resource ID";
    quantity.querySelector("input").max = isCpu ? 1000 : 99;
  }
  updateStep();
  operation.addEventListener("change", updateStep);

  const remove = editorButton("Remove step", "editor-link");
  remove.addEventListener("click", () => row.remove());
  row.append(operation, quantity, remove);
  container.append(row);
  return operation;
}

function createTask(task) {
  const card = editorElement("section", "", "task-card");
  const top = editorElement("div", "", "task-card-heading");
  const title = editorElement("h4", task.name);
  const remove = editorButton("Remove task", "editor-link");
  remove.addEventListener("click", () => {
    card.remove();
    addTaskButton.disabled = false;
  });
  top.append(title, remove);

  const properties = editorElement("div", "", "task-properties");
  const name = field("Task name", task.name);
  name.querySelector("input").addEventListener("input", (event) => {
    title.textContent = event.target.value || "Unnamed task";
  });
  properties.append(name, field("Priority", task.priority, 1, 99),
    field("Start tick", task.release, 0, 10000), field("Deadline (ticks)", task.period, 1, 10000));

  const steps = editorElement("div", "", "task-steps");
  task.steps.forEach(({kind, amount}) => addStep(steps, kind, amount));
  const add = editorButton("+ Add step", "editor-link");
  add.addEventListener("click", () => addStep(steps, "cpu", 1).focus());
  card.append(top, properties, steps, add);
  taskCards.append(card);
  addTaskButton.disabled = taskCards.children.length >= 26;
  return name.querySelector("input");
}

function defaultTask() {
  const existing = new Set([...taskCards.querySelectorAll(".task-properties label:first-child input")]
    .map((input) => input.value));
  while (existing.has("Task" + nextTask)) nextTask++;
  return {name: "Task" + nextTask++, priority: 10, release: 0, period: 20,
    steps: [{kind: "cpu", amount: 4}]};
}

function readTasks(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const csv = lines[0] === "name,priority,release,period,steps";
  if (csv) lines.shift();
  if (lines.length > 26) throw new Error("Use at most 26 tasks.");
  return lines.map((line) => {
    const columns = line.split(csv ? /,\s*/ : /\s+/);
    const [name, priority, release, period, ...rest] = columns;
    const tokens = csv ? rest.flatMap((item) => item.split(/\s+/)) : rest;
    if (!/^[A-Za-z0-9_-]{1,39}$/.test(name) ||
        ![priority, release, period].every((value) => /^\d+$/.test(value)) ||
        !tokens.length || !tokens.every((token) => /^[+-]?\d+$/.test(token)) ||
        (csv && columns.length !== 5)) {
      throw new Error("Check the task format and make sure each task has a name, priority, start, deadline, and at least one step.");
    }
    const steps = [];
    for (const token of tokens) {
      const kind = token.startsWith("+") ? "lock" : token.startsWith("-") ? "unlock" : "cpu";
      const amount = Math.abs(Number(token));
      const last = steps.at(-1);
      if (kind === "cpu" && last?.kind === "cpu" && last.amount + amount <= 1000) last.amount += amount;
      else steps.push({kind, amount});
    }
    return {name, priority, release, period, steps};
  });
}

function serializeTaskCards() {
  return [...taskCards.children].map((card) => {
    const fields = [...card.querySelectorAll(".task-properties input")].map((input) => input.value);
    const steps = [...card.querySelectorAll(".task-step")].map((step) => {
      const kind = step.querySelector("select").value;
      const prefix = kind === "lock" ? "+" : kind === "unlock" ? "-" : "";
      return prefix + step.querySelector("input").value;
    });
    return [...fields, ...steps].join(" ");
  }).join("\n") + "\n";
}

function editorWorkload() {
  const text = textMode.checked ? workloadText.value : serializeTaskCards();
  const tasks = readTasks(text);
  if (!tasks.length) throw new Error("Add at least one task before running.");
  for (const task of tasks) {
    const locks = [];
    let hasCpu = false;
    for (const {kind, amount} of task.steps) {
      if (kind === "cpu") hasCpu = hasCpu || amount > 0;
      if (kind === "lock") {
        if (locks.includes(amount)) throw new Error(task.name + " already holds resource " + amount + ".");
        locks.push(amount);
      }
      if (kind === "unlock" && locks.pop() !== amount) {
        throw new Error(task.name + " cannot unlock resource " + amount + ". Unlock the most recently locked resource first.");
      }
    }
    if (locks.length) {
      throw new Error(task.name + " still holds resource " + locks.at(-1) + ". Add a matching Unlock step.");
    }
    if (!hasCpu) throw new Error(task.name + " needs a CPU work step with at least 1 tick.");
  }
  return text;
}

function changeEditorMode() {
  taskEditor.hidden = textMode.checked;
  textEditor.hidden = !textMode.checked;
  taskCards.querySelectorAll("input, select").forEach((control) => { control.disabled = textMode.checked; });
}

function loadEditorWorkload(text) {
  const tasks = readTasks(text);
  taskCards.replaceChildren();
  tasks.forEach(createTask);
  addTaskButton.disabled = tasks.length >= 26;
  workloadText.value = text;
  changeEditorMode();
}

addTaskButton.addEventListener("click", () => createTask(defaultTask()).focus());
textMode.addEventListener("change", () => {
  const message = document.getElementById("live-status");
  if (textMode.checked) {
    workloadText.value = serializeTaskCards();
    changeEditorMode();
    workloadText.focus();
  } else {
    try {
      loadEditorWorkload(workloadText.value);
    } catch (error) {
      textMode.checked = true;
      message.textContent = error.message;
      return;
    }
  }
  message.textContent = "";
});

createTask(defaultTask());
