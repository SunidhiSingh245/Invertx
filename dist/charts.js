"use strict";

const chartModes = ["Plain", "PIP", "PCP"];
const seriesClasses = ["plain-series", "pip-series", "pcp-series"];
const seriesColors = ["#a84d2b", "#98632b", "#4b5135"];
const chartElement = (id) => document.getElementById(id);


function chartBars(id, values, unit) {
  const container = chartElement(id);
  container.replaceChildren();
  const peak = Math.max(1, ...values);
  const magnitude = 10 ** Math.floor(Math.log10(peak));
  const step = Math.max(1, Math.ceil(peak / 4 / (magnitude / 10)) * magnitude / 10);
  const maximum = step * 4;
  const axis = document.createElement("div");
  axis.className = "plot-axis";
  axis.setAttribute("aria-hidden", "true");
  for (let tick = 4; tick >= 0; tick--) {
    const label = document.createElement("span");
    label.textContent = Number((tick * step).toPrecision(8));
    axis.append(label);
  }

  const plot = document.createElement("div");
  plot.className = "plot-columns";
  chartModes.forEach((mode, index) => {
    const column = document.createElement("div");
    column.className = "plot-column " + seriesClasses[index];
    const fill = document.createElement("div");
    fill.className = "plot-bar";
    fill.style.height = 100 * values[index] / maximum + "%";
    fill.setAttribute("role", "img");
    fill.setAttribute("aria-label", mode + ": " + values[index] + " " + unit);
    const number = document.createElement("b");
    number.textContent = values[index];
    number.className = "plot-value";
    number.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = mode;
    label.className = "plot-category";
    fill.append(number);
    column.append(fill, label);
    plot.append(column);
  });
  container.className = "bar-plot";
  container.append(axis, plot);
}
function showWaitChart(rows) {
  const waits = chartModes.map((mode) => rows.reduce((maximum, row) =>
    row.mode === mode && row.event === "ready" ? Math.max(maximum, Number(row.duration)) : maximum, 0));
  chartBars("wait-chart", waits, "ticks");
}

function showStressCharts(rows) {
  const sizes = [...new Set(rows.map((row) => Number(row[2])))].sort((a, b) => a - b);
  const averages = chartModes.map((mode) => sizes.map((size) => {
    const selected = rows.filter((row) => row[3] === mode && Number(row[2]) === size);
    return selected.reduce((sum, row) => sum + Number(row[4]), 0) / selected.length;
  }));
  const misses = chartModes.map((mode) => rows.reduce((sum, row) =>
    row[3] === mode ? sum + Number(row[5]) : sum, 0));

  chartBars("deadline-chart", misses, "missed deadlines");
  drawContention(sizes, averages);
  renderContentionValues(sizes, averages);
}

function drawContention(sizes, averages) {
  const canvas = chartElement("contention-plot");
  const ctx = canvas.getContext("2d");
  const left = 56, right = canvas.width - 18, top = 18, bottom = canvas.height - 43;
  const limit = Math.max(4, Math.ceil(Math.max(...averages.flat()) / 4) * 4);
  const x = (index) => sizes.length > 1 ? left + index * (right - left) / (sizes.length - 1) : (left + right) / 2;
  const y = (value) => bottom - value * (bottom - top) / limit;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = "14px system-ui";
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  for (let step = 0; step <= 4; step++) {
    const value = step * limit / 4;
    ctx.strokeStyle = "#cfc5b5";
    ctx.fillStyle = "#4d463c";
    ctx.beginPath();
    ctx.moveTo(left, y(value));
    ctx.lineTo(right, y(value));
    ctx.stroke();
    ctx.fillText(String(value), left - 8, y(value));
  }
  ctx.textAlign = "center";
  sizes.forEach((size, index) => ctx.fillText(String(size), x(index), bottom + 18));
  ctx.fillText("Tasks", (left + right) / 2, canvas.height - 13);
  ctx.save();
  ctx.translate(22, (top + bottom) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText("Wait (ticks)", 0, 0);
  ctx.restore();
  averages.forEach((series, mode) => {
    ctx.strokeStyle = ctx.fillStyle = seriesColors[mode];
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    series.forEach((value, index) => {
      if (index) ctx.lineTo(x(index), y(value));
      else ctx.moveTo(x(index), y(value));
    });
    ctx.stroke();
    series.forEach((value, index) => {
      ctx.beginPath();
      ctx.arc(x(index), y(value), 4, 0, Math.PI * 2);
      ctx.fill();
    });
  });
}

function renderContentionValues(sizes, averages) {
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  ["Tasks", ...chartModes].forEach((label) => {
    const cell = document.createElement("th");
    cell.textContent = label;
    head.append(cell);
  });
  const body = table.createTBody();
  sizes.forEach((size, index) => {
    const row = body.insertRow();
    [size, ...averages.map((series) => series[index].toFixed(1))].forEach((value) => {
      row.insertCell().textContent = value;
    });
  });
  chartElement("contention-values").replaceChildren(table);
}
