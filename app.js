const STORAGE_KEY = "call-link-monitor-settings";

const defaults = {
  targetUrl: "https://cloudflare.com/cdn-cgi/trace",
  intervalMs: 1000,
  timeoutMs: 3000,
  historyWindow: 300,
  displayMax: 300,
  warnLatency: 100,
  badLatency: 200,
  jitter: 50,
  badJitter: 100,
  lossWindow: 15,
  statusWindow: 60,
  sustain: 3,
  recovery: 2,
};

const state = {
  running: false,
  timer: null,
  startTime: 0,
  samples: [],
  events: [],
};

const ids = [
  "targetUrl",
  "intervalMs",
  "timeoutMs",
  "historyWindow",
  "displayMax",
  "warnLatency",
  "badLatency",
  "jitter",
  "badJitter",
  "lossWindow",
  "statusWindow",
  "sustain",
  "recovery",
];

const elements = Object.fromEntries(
  [
    ...ids,
    "startStopButton",
    "resetButton",
    "exportButton",
    "verdictBadge",
    "nowValue",
    "avgLabel",
    "avgValue",
    "avgJitterLabel",
    "avgJitterValue",
    "maxJitterLabel",
    "maxJitterValue",
    "lossLabel",
    "lossValue",
    "eventLog",
    "chart",
  ].map((id) => [id, document.getElementById(id)])
);

function loadSettings() {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY)) };
  } catch {
    return { ...defaults };
  }
}

function readSettings() {
  const settings = {};
  for (const id of ids) {
    if (id === "targetUrl") {
      settings[id] = elements[id].value.trim();
    } else {
      settings[id] = Number(elements[id].value);
    }
  }
  return settings;
}

function saveSettings() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(readSettings()));
}

function applySettings(settings) {
  for (const id of ids) {
    elements[id].value = settings[id];
  }
  updateLabels(settings);
}

function updateLabels(settings) {
  elements.avgLabel.textContent = `${settings.statusWindow}s avg`;
  elements.avgJitterLabel.textContent = `${settings.statusWindow}s avg jitter`;
  elements.maxJitterLabel.textContent = `${settings.statusWindow}s max jitter`;
  elements.lossLabel.textContent = `${settings.lossWindow}s loss`;
}

function formatMs(value) {
  return Number.isFinite(value) ? `${value.toFixed(1)} ms` : "--";
}

function elapsedSeconds() {
  return (performance.now() - state.startTime) / 1000;
}

function recentSamples(now, seconds) {
  const cutoff = now - seconds;
  return state.samples.filter((sample) => sample.t >= cutoff);
}

function statsFor(now, seconds) {
  const samples = recentSamples(now, seconds);
  const latencies = samples
    .filter((sample) => sample.ok)
    .map((sample) => sample.latency);
  const losses = samples.length - latencies.length;

  if (!latencies.length) {
    return {
      avg: NaN,
      avgJitter: NaN,
      maxJitter: NaN,
      losses,
      swingCount: 0,
    };
  }

  const swings = [];
  for (let i = 1; i < latencies.length; i += 1) {
    swings.push(Math.abs(latencies[i] - latencies[i - 1]));
  }

  return {
    avg: latencies.reduce((total, value) => total + value, 0) / latencies.length,
    avgJitter: swings.length
      ? swings.reduce((total, value) => total + value, 0) / swings.length
      : 0,
    maxJitter: swings.length ? Math.max(...swings) : 0,
    losses,
    swingCount: swings.length,
  };
}

function jitterEventCount(now, seconds, threshold) {
  const latencies = recentSamples(now, seconds)
    .filter((sample) => sample.ok)
    .map((sample) => sample.latency);
  let count = 0;
  for (let i = 1; i < latencies.length; i += 1) {
    if (Math.abs(latencies[i] - latencies[i - 1]) >= threshold) {
      count += 1;
    }
  }
  return count;
}

function sampleClass(sample, previousLatency, settings) {
  if (!sample.ok) {
    return { state: "loss", reason: "packet loss" };
  }

  const jitter = Number.isFinite(previousLatency)
    ? Math.abs(sample.latency - previousLatency)
    : 0;
  if (sample.latency >= settings.badLatency) {
    return { state: "bad", reason: "high latency" };
  }
  if (jitter >= settings.jitter) {
    return { state: "jitter", reason: "jitter" };
  }
  if (sample.latency >= settings.warnLatency) {
    return { state: "warn", reason: "elevated latency" };
  }
  return { state: "good", reason: "good" };
}

function rollingStatus(statusStats, lossStats, recentBadJitterEvents, settings) {
  if (lossStats.losses > 0) {
    return { key: "loss", label: "Packet loss" };
  }
  if (Number.isFinite(statusStats.avg) && statusStats.avg >= settings.badLatency) {
    return { key: "poor", label: "Poor" };
  }
  if (recentBadJitterEvents >= 2) {
    return { key: "poor", label: "Poor" };
  }
  if (
    statusStats.swingCount >= 5 &&
    Number.isFinite(statusStats.avgJitter) &&
    statusStats.avgJitter >= settings.jitter
  ) {
    return { key: "unstable", label: "Unstable" };
  }
  if (lossStats.maxJitter >= settings.badJitter) {
    return { key: "watch", label: "Watch" };
  }
  if (Number.isFinite(statusStats.avg) && statusStats.avg >= settings.warnLatency) {
    return { key: "watch", label: "Watch" };
  }
  return { key: "good", label: "Good" };
}

function impactRegions(samples, settings) {
  const regions = [];
  let pendingStart = null;
  let pendingReason = null;
  let activeStart = null;
  let activeReason = null;
  let healthySince = null;
  let previousLatency = NaN;

  for (const sample of samples) {
    const classification = sampleClass(sample, previousLatency, settings);
    if (sample.ok) {
      previousLatency = sample.latency;
    }

    if (classification.state !== "good") {
      healthySince = null;
      if (activeStart !== null) {
        if (classification.reason !== activeReason) {
          activeReason = "video impact";
        }
        continue;
      }
      if (pendingStart === null) {
        pendingStart = sample.t;
        pendingReason = classification.reason;
      } else if (sample.t - pendingStart >= settings.sustain) {
        activeStart = pendingStart;
        activeReason = pendingReason;
      } else if (classification.reason !== pendingReason) {
        pendingReason = "video impact";
      }
      continue;
    }

    pendingStart = null;
    pendingReason = null;
    if (activeStart === null) {
      continue;
    }
    if (healthySince === null) {
      healthySince = sample.t;
    } else if (sample.t - healthySince >= settings.recovery) {
      regions.push({ start: activeStart, end: healthySince, reason: activeReason });
      activeStart = null;
      activeReason = null;
      healthySince = null;
    }
  }

  if (activeStart !== null && samples.length) {
    regions.push({
      start: activeStart,
      end: samples[samples.length - 1].t,
      reason: activeReason,
    });
  }
  return regions;
}

function addEvent(message) {
  state.events.unshift(`${new Date().toLocaleTimeString()} ${message}`);
  state.events = state.events.slice(0, 12);
}

function trimHistory(now, settings) {
  const cutoff = now - settings.historyWindow;
  state.samples = state.samples.filter((sample) => sample.t >= cutoff);
}

async function probe(settings) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), settings.timeoutMs);
  const started = performance.now();

  try {
    await fetch(`${settings.targetUrl}${cacheBustSeparator(settings.targetUrl)}_probe=${Date.now()}`, {
      cache: "no-store",
      mode: "cors",
      signal: controller.signal,
    });
    const latency = performance.now() - started;
    pushSample({ ok: true, latency, reason: "" }, settings);
  } catch (error) {
    const latency = performance.now() - started;
    pushSample({
      ok: false,
      latency: NaN,
      reason: error.name === "AbortError" ? `timeout after ${settings.timeoutMs} ms` : "fetch failed",
    }, settings);
  } finally {
    clearTimeout(timeout);
  }
}

function cacheBustSeparator(url) {
  return url.includes("?") ? "&" : "?";
}

function pushSample(sample, settings) {
  const now = elapsedSeconds();
  const previous = [...state.samples].reverse().find((item) => item.ok);
  const fullSample = {
    ...sample,
    t: now,
  };
  state.samples.push(fullSample);
  trimHistory(now, settings);

  if (!fullSample.ok) {
    addEvent(fullSample.reason);
  } else if (fullSample.latency > settings.displayMax) {
    addEvent(`off-scale latency ${fullSample.latency.toFixed(0)} ms`);
  } else if (previous && Math.abs(fullSample.latency - previous.latency) >= settings.badJitter) {
    addEvent(`large jitter ${Math.abs(fullSample.latency - previous.latency).toFixed(0)} ms`);
  }

  render(settings);
}

function setRunning(nextRunning) {
  state.running = nextRunning;
  elements.startStopButton.textContent = nextRunning ? "Stop" : "Start";
}

function start() {
  const settings = readSettings();
  saveSettings();
  updateLabels(settings);

  if (!state.samples.length) {
    state.startTime = performance.now();
  }
  setRunning(true);
  probe(settings);
  state.timer = setInterval(() => probe(readSettings()), settings.intervalMs);
}

function stop() {
  clearInterval(state.timer);
  state.timer = null;
  setRunning(false);
}

function reset() {
  stop();
  state.samples = [];
  state.events = [];
  state.startTime = performance.now();
  render(readSettings());
}

function exportCsv() {
  const rows = [
    "elapsed_seconds,latency_ms,ok,reason",
    ...state.samples.map((sample) => [
      sample.t.toFixed(3),
      Number.isFinite(sample.latency) ? sample.latency.toFixed(3) : "",
      sample.ok ? "true" : "false",
      JSON.stringify(sample.reason || ""),
    ].join(",")),
  ];
  const blob = new Blob([rows.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `call-link-monitor-${new Date().toISOString()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function render(settings) {
  updateLabels(settings);
  renderStats(settings);
  renderEvents();
  drawChart(settings);
}

function renderStats(settings) {
  const now = state.samples.length ? state.samples[state.samples.length - 1].t : 0;
  const latest = state.samples[state.samples.length - 1];
  const statusStats = statsFor(now, settings.statusWindow);
  const lossStats = statsFor(now, settings.lossWindow);
  const recentBadJitterEvents = jitterEventCount(
    now,
    settings.lossWindow,
    settings.badJitter
  );
  const verdict = latest
    ? rollingStatus(statusStats, lossStats, recentBadJitterEvents, settings)
    : { key: "idle", label: state.running ? "Starting" : "Idle" };

  elements.verdictBadge.className = `verdict verdict-${verdict.key}`;
  elements.verdictBadge.textContent = verdict.label;
  elements.nowValue.textContent = latest
    ? latest.ok
      ? formatMs(latest.latency)
      : "loss"
    : "--";
  elements.avgValue.textContent = formatMs(statusStats.avg);
  elements.avgJitterValue.textContent = formatMs(statusStats.avgJitter);
  elements.maxJitterValue.textContent = formatMs(statusStats.maxJitter);
  elements.lossValue.textContent = String(lossStats.losses);
}

function renderEvents() {
  elements.eventLog.innerHTML = "";
  for (const event of state.events) {
    const item = document.createElement("li");
    item.textContent = event;
    elements.eventLog.appendChild(item);
  }
}

function drawChart(settings) {
  const canvas = elements.chart;
  const rect = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * scale));
  canvas.height = Math.max(1, Math.floor(rect.height * scale));

  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  const width = rect.width;
  const height = rect.height;
  const pad = { top: 24, right: 22, bottom: 42, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const latestT = state.samples.length ? state.samples[state.samples.length - 1].t : 0;
  const startT = Math.max(0, latestT - settings.historyWindow);
  const endT = Math.max(settings.historyWindow, latestT);
  const visibleSamples = state.samples.filter((sample) => sample.t >= startT);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#0c1012";
  ctx.fillRect(0, 0, width, height);

  const xFor = (t) => pad.left + ((t - startT) / (endT - startT || 1)) * plotW;
  const yFor = (latency) => {
    const clipped = Math.min(latency, settings.displayMax);
    return pad.top + plotH - (clipped / settings.displayMax) * plotH;
  };

  drawImpactRegions(ctx, visibleSamples, settings, xFor, pad, plotH);
  drawGrid(ctx, settings, pad, plotW, plotH, xFor, startT, endT);
  drawThreshold(ctx, settings.warnLatency, "warning", "#f2c94c", settings, pad, plotW, yFor);
  drawThreshold(ctx, settings.badLatency, "poor", "#ff6b6b", settings, pad, plotW, yFor);
  drawLatencyLine(ctx, visibleSamples, xFor, yFor);
  drawLossAndSpikeMarkers(ctx, visibleSamples, settings, xFor, yFor, pad, plotH);
  drawLegend(ctx, settings, pad);
}

function drawGrid(ctx, settings, pad, plotW, plotH, xFor, startT, endT) {
  ctx.strokeStyle = "#20272b";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#98a2a3";
  ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

  for (let i = 0; i <= 5; i += 1) {
    const y = pad.top + (plotH / 5) * i;
    const value = settings.displayMax - (settings.displayMax / 5) * i;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + plotW, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(value)}`, 8, y + 4);
  }

  for (let i = 0; i <= 6; i += 1) {
    const t = startT + ((endT - startT) / 6) * i;
    const x = xFor(t);
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, pad.top + plotH);
    ctx.stroke();
    ctx.fillText(`${Math.round(t)}s`, x - 12, pad.top + plotH + 24);
  }

  ctx.strokeStyle = "#3a4347";
  ctx.beginPath();
  ctx.rect(pad.left, pad.top, plotW, plotH);
  ctx.stroke();
  ctx.fillText("Latency (ms)", 8, 16);
}

function drawThreshold(ctx, value, label, color, settings, pad, plotW, yFor) {
  if (value > settings.displayMax) {
    return;
  }
  const y = yFor(value);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(pad.left, y);
  ctx.lineTo(pad.left + plotW, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.fillText(`${label} ${value} ms`, pad.left + 8, y - 6);
  ctx.restore();
}

function drawLatencyLine(ctx, samples, xFor, yFor) {
  ctx.strokeStyle = "#76a9ff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  let drawing = false;
  for (const sample of samples) {
    if (!sample.ok) {
      drawing = false;
      continue;
    }
    const x = xFor(sample.t);
    const y = yFor(sample.latency);
    if (!drawing) {
      ctx.moveTo(x, y);
      drawing = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

function drawLossAndSpikeMarkers(ctx, samples, settings, xFor, yFor, pad, plotH) {
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  for (const sample of samples) {
    const x = xFor(sample.t);
    if (!sample.ok) {
      ctx.strokeStyle = "#ff6b6b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, pad.top + plotH - 24);
      ctx.lineTo(x, pad.top + plotH - 4);
      ctx.stroke();
      continue;
    }

    if (sample.latency > settings.displayMax) {
      const y = yFor(settings.displayMax) + 8;
      ctx.fillStyle = "#ff6b6b";
      ctx.beginPath();
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x - 5, y + 2);
      ctx.lineTo(x + 5, y + 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillText(`${sample.latency.toFixed(0)} ms`, x + 7, y + 4);
    }
  }
}

function drawImpactRegions(ctx, samples, settings, xFor, pad, plotH) {
  ctx.fillStyle = "rgba(255, 107, 107, 0.16)";
  ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  for (const region of impactRegions(samples, settings)) {
    const x1 = xFor(region.start);
    const x2 = xFor(region.end);
    ctx.fillRect(x1, pad.top, Math.max(2, x2 - x1), plotH);
    ctx.fillStyle = "#ff9a9a";
    ctx.fillText(region.reason, x1 + 4, pad.top + 16);
    ctx.fillStyle = "rgba(255, 107, 107, 0.16)";
  }
}

function drawLegend(ctx, settings, pad) {
  ctx.fillStyle = "#98a2a3";
  ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  ctx.textAlign = "right";
  ctx.fillText(
    "blue: latency   red ticks: loss   triangles: off-scale spikes",
    elements.chart.getBoundingClientRect().width - 22,
    16
  );
  ctx.textAlign = "left";
}

function bindEvents() {
  elements.startStopButton.addEventListener("click", () => {
    if (state.running) {
      stop();
    } else {
      start();
    }
  });
  elements.resetButton.addEventListener("click", reset);
  elements.exportButton.addEventListener("click", exportCsv);

  for (const id of ids) {
    elements[id].addEventListener("change", () => {
      const settings = readSettings();
      saveSettings();
      render(settings);
      if (state.running && id === "intervalMs") {
        stop();
        start();
      }
    });
  }

  window.addEventListener("resize", () => render(readSettings()));
}

applySettings(loadSettings());
bindEvents();
state.startTime = performance.now();
render(readSettings());
