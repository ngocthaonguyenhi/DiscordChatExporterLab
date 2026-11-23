import { DiscordClient } from "../src/lib/api.js";
import { FORMATS, normalizeChannel, normalizeMessage } from "../src/lib/formatters.js";
import { channelUrl, toHTML } from "../src/lib/html.js";
import { guildIconUrl, isSystemMessage } from "../src/lib/normalize.js";
import { formatDateTime, isSnowflake, pad2, sanitizeFilename, snowflakeToMs } from "../src/lib/util.js";
import { formatBytes, formatDuration, setIcon } from "../src/ui/dom.js";

const $ = (id) => document.getElementById(id);
const PREVIEW_LIMIT = 200;
const PREVIEW_INTERVAL_MS = 1500;

const ICON_PAUSE = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14"/><path d="M15 5v14"/></svg><span>Pause</span>';
const ICON_RESUME = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l11-7z"/></svg><span>Resume</span>';

const controller = new AbortController();
const state = {
  phase: "starting", // starting | running | paused | done | error
  opts: null,
  ctx: null, // export context (without exportedAt / partial)
  baseName: "export",
  normalized: [], // newest first, as returned by the API
  attachments: 0,
  authors: new Set(),
  progress: 0,
  partial: false,
  stopRequested: false,
  resume: null,
  startedAt: Date.now(),
  pausedAt: null,
  pausedTotal: 0,
  previewTimer: null,
  files: new Map(), // key -> { li, url }
};

// ---------------------------------------------------------------------------
// Params / token
// ---------------------------------------------------------------------------

function parseParams() {
  const p = new URLSearchParams(location.search);
  const tabId = Number(p.get("tabId"));
  const guildId = p.get("guildId");
  const channelId = p.get("channelId");
  const formats = (p.get("formats") || "html")
    .split(",")
    .filter((f) => Object.prototype.hasOwnProperty.call(FORMATS, f));
  const num = (key) => {
    const v = Number(p.get(key));
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  if (!Number.isInteger(tabId)) throw new Error("Missing tab id.");
  if (!isSnowflake(channelId)) throw new Error("Invalid channel id.");
  if (guildId !== "@me" && !isSnowflake(guildId)) throw new Error("Invalid server id.");
  if (formats.length === 0) throw new Error("No export format selected.");
  return {
    tabId,
    guildId,
    channelId,
    formats,
    afterMs: num("after"),
    beforeMs: num("before"),
    limit: num("limit") || 0,
    auto: p.get("auto") !== "0",
  };
}

async function getToken(tabId) {
  let res = null;
  try {
    res = await chrome.tabs.sendMessage(tabId, { type: "dme:get-token" });
  } catch {
    /* tab closed or content script missing */
  }
  if (!res || !res.token) {
    throw new Error("Could not read your session from the Discord tab. Keep it open, reload it, and try again.");
  }
  return res.token;
}

// ---------------------------------------------------------------------------
// UI state
// ---------------------------------------------------------------------------

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = `status-text ${kind || "muted"}`;
}

function setPhase(phase) {
  state.phase = phase;
  const labels = {
    starting: "Starting",
    running: "Running",
    paused: "Paused",
    done: state.partial ? "Stopped" : "Completed",
    error: "Error",
  };
  $("pill").className = `pill ${phase === "starting" ? "" : phase}`;
  $("pill-text").textContent = labels[phase];

  const active = phase === "running" || phase === "paused";
  $("pause").disabled = !active;
  $("stop").disabled = !active;
  $("pause").innerHTML = phase === "paused" ? ICON_RESUME : ICON_PAUSE;
  $("pause").className = `btn ${phase === "paused" ? "btn-primary" : "btn-warn"}`;
  $("pause").hidden = phase === "done" || phase === "error";
  $("stop").hidden = phase === "done" || phase === "error";

  $("bar").classList.toggle("paused", phase === "paused");
  $("bar").classList.toggle("error", phase === "error");
  if (phase === "done" || phase === "error") $("bar").classList.remove("indeterminate");

  if (phase === "paused" && state.pausedAt === null) state.pausedAt = Date.now();
  if (phase !== "paused" && state.pausedAt !== null) {
    state.pausedTotal += Date.now() - state.pausedAt;
    state.pausedAt = null;
  }
  updateTitle();
  updateDownloadButtons();
}

function activeMs() {
  const paused = state.pausedTotal + (state.pausedAt !== null ? Date.now() - state.pausedAt : 0);
  return Date.now() - state.startedAt - paused;
}

function updateTitle() {
  const name = state.ctx ? (state.ctx.guild ? `#${state.ctx.channel.name}` : state.ctx.channel.name) : "channel";
  const pct = Math.round(state.progress * 100);
  const prefix = {
    starting: "Starting",
    running: `${pct}% · Exporting`,
    paused: `Paused ${pct}% ·`,
    done: "Done ·",
    error: "Error ·",
  }[state.phase];
  document.title = `${prefix} ${name} - Message Exporter`;
}

function setProgress(fraction) {
  state.progress = Math.max(0, Math.min(1, fraction));
  const pct = Math.round(state.progress * 100);
  $("bar-fill").style.width = `${pct}%`;
  $("bar").setAttribute("aria-valuenow", String(pct));
  $("percent").textContent = `${pct}%`;
  updateTitle();
}

function updateStats() {
  const count = state.normalized.length;
  $("count").textContent = count.toLocaleString();
  $("attachments").textContent = state.attachments.toLocaleString();
  $("people").textContent = state.authors.size.toLocaleString();
  const secs = activeMs() / 1000;
  $("speed").textContent = count && secs > 1 ? (count / secs).toFixed(count / secs >= 10 ? 0 : 1) : "—";
}

function tick() {
  if (state.phase === "running" || state.phase === "paused" || state.phase === "starting") {
    $("elapsed").textContent = formatDuration(activeMs());
    if (state.phase === "running") updateStats();
  }
}

function describeRange(opts) {
  const day = (ms) => formatDateTime(new Date(ms).toISOString()).slice(0, 16);
  let text = "All time";
  if (opts.afterMs && opts.beforeMs) text = `${day(opts.afterMs)} → ${day(opts.beforeMs)}`;
  else if (opts.afterMs) text = `Since ${day(opts.afterMs)}`;
  else if (opts.beforeMs) text = `Until ${day(opts.beforeMs)}`;
  if (opts.limit) text += ` · max ${opts.limit.toLocaleString()}`;
  return text;
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

function ingest(batch) {
  for (const m of batch) {
    const n = normalizeMessage(m);
    state.normalized.push(n);
    state.attachments += n.attachments.length + (n.forwarded ? n.forwarded.attachments.length : 0);
    if (n.author && !isSystemMessage(n)) state.authors.add(n.author.id);
  }

  const { opts } = state;
  const oldest = Date.parse(batch[batch.length - 1].timestamp);
  const end = opts.beforeMs || Date.now();
  const start = opts.afterMs || snowflakeToMs(opts.channelId);
  let fraction = end > start && Number.isFinite(oldest) ? (end - oldest) / (end - start) : 0;
  if (opts.limit) fraction = Math.max(fraction, state.normalized.length / opts.limit);
  $("bar").classList.remove("indeterminate");
  setProgress(Math.min(fraction, 0.99));

  updateStats();
  setStatus(`Fetched back to ${formatDateTime(batch[batch.length - 1].timestamp)}`);
  updateDownloadButtons();
  schedulePreview();
}

/** Chronological (oldest first) copy of everything fetched so far. */
function chronological() {
  return state.normalized.slice().reverse();
}

function exportContext() {
  return { ...state.ctx, exportedAt: new Date().toISOString(), partial: state.phase !== "done" || state.partial };
}

function timestampForFilename(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

function updateDownloadButtons() {
  const has = state.normalized.length > 0;
  for (const btn of document.querySelectorAll(".dl")) btn.disabled = !has;
  $("dl-links").disabled = !has || state.attachments === 0;
  $("dl-links-label").textContent = state.attachments
    ? `Attachment links (${state.attachments.toLocaleString()}) · .txt`
    : "Attachment links (.txt)";
  let hint = "Available once messages arrive";
  if (has) {
    hint =
      state.phase === "done"
        ? state.partial
          ? "Partial export - everything fetched before stopping"
          : "Export complete"
        : "Snapshot of what's been fetched so far";
  }
  $("downloads-hint").textContent = hint;
}

function saveFile(key, content, filename, mime, label) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);

  const previous = state.files.get(key);
  if (previous) {
    URL.revokeObjectURL(previous.url);
    previous.li.remove();
  }

  const li = document.createElement("li");
  const ext = document.createElement("span");
  ext.className = "ext";
  ext.textContent = label;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.textContent = filename;
  a.title = `Download ${filename} again`;
  const size = document.createElement("span");
  size.className = "size";
  size.textContent = formatBytes(blob.size);
  li.append(ext, a, size);
  $("files").prepend(li);
  state.files.set(key, { li, url });
  a.click();
}

function downloadFormat(key) {
  const fmt = FORMATS[key];
  if (!fmt || !state.normalized.length) return;
  const content = fmt.render(chronological(), exportContext());
  saveFile(key, content, `${state.baseName}.${fmt.ext}`, fmt.mime, fmt.ext.toUpperCase());
}

function downloadAttachmentLinks() {
  const lines = [];
  for (const m of chronological()) {
    const list = [...m.attachments, ...(m.forwarded ? m.forwarded.attachments : [])];
    for (const a of list) lines.push(`${formatDateTime(m.timestamp)}\t${a.filename}\t${a.url}`);
  }
  if (!lines.length) return;
  const header = "# Attachment links (Discord CDN links expire after a while)\n# time\tfilename\turl\n";
  saveFile("links", header + lines.join("\n") + "\n", `${state.baseName} - attachments.txt`, "text/plain;charset=utf-8", "LINKS");
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

function schedulePreview() {
  if (state.previewTimer) return;
  state.previewTimer = setTimeout(() => {
    state.previewTimer = null;
    renderPreview();
  }, PREVIEW_INTERVAL_MS);
}

function currentTheme() {
  return document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("theme-label").textContent = theme === "light" ? "☀ Light" : "☾ Dark";
  if (state.normalized.length && state.ctx) renderPreview();
}

function renderPreview() {
  if (state.previewTimer) {
    clearTimeout(state.previewTimer);
    state.previewTimer = null;
  }
  const total = state.normalized.length;
  if (!total || !state.ctx) return;
  // The oldest messages fetched so far: during the export this is the batch that just arrived,
  // once finished it is the beginning of the conversation.
  const slice = state.normalized.slice(-PREVIEW_LIMIT).reverse();
  $("preview").srcdoc = toHTML(slice, exportContext(), { embedded: true, theme: currentTheme() });
  $("preview").hidden = false;
  $("preview-empty").hidden = true;

  const shown = slice.length.toLocaleString();
  const all = total.toLocaleString();
  if (state.phase === "done") {
    $("preview-count").textContent =
      total > PREVIEW_LIMIT ? `First ${shown} of ${all} messages · download HTML for the full log` : `${all} messages`;
  } else {
    $("preview-count").textContent = total > PREVIEW_LIMIT ? `Latest batch · ${shown} of ${all} fetched` : `${all} fetched`;
  }
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

function waitWhilePaused() {
  if (state.phase !== "paused") return null;
  return new Promise((resolve) => {
    state.resume = resolve;
  });
}

function togglePause() {
  if (state.phase === "running") {
    setPhase("paused");
    setStatus("Paused - no requests are being sent. Resume to continue, or download what you have.");
    renderPreview();
  } else if (state.phase === "paused") {
    setPhase("running");
    setStatus("Resuming…");
    const resume = state.resume;
    state.resume = null;
    if (resume) resume();
  }
}

function stop() {
  if (state.phase !== "running" && state.phase !== "paused") return;
  state.stopRequested = true;
  $("stop").disabled = true;
  $("pause").disabled = true;
  setStatus("Stopping…");
  controller.abort();
  const resume = state.resume;
  state.resume = null;
  if (resume) resume();
}

function bindControls() {
  $("pause").addEventListener("click", togglePause);
  $("stop").addEventListener("click", stop);
  $("theme-btn").addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    applyTheme(next);
    try {
      chrome.storage.local.set({ uiTheme: next });
    } catch {
      /* ignore */
    }
  });
  for (const btn of document.querySelectorAll(".dl")) {
    btn.addEventListener("click", () => downloadFormat(btn.dataset.format));
  }
  $("dl-links").addEventListener("click", downloadAttachmentLinks);
  window.addEventListener("beforeunload", (event) => {
    if (state.phase === "running" || state.phase === "paused") {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function loadContext(client, opts) {
  setStatus("Loading channel info…");
  const channel = normalizeChannel(await client.getChannel(opts.channelId));
  let guild = null;
  const roles = {};
  const channels = { [channel.id]: channel.name };
  if (opts.guildId !== "@me") {
    try {
      const g = await client.getGuild(opts.guildId);
      guild = { id: g.id, name: g.name, icon_url: guildIconUrl(g) };
      for (const r of g.roles || []) roles[r.id] = { name: r.name, color: r.color || 0 };
    } catch {
      guild = { id: opts.guildId, name: opts.guildId, icon_url: null };
    }
    try {
      for (const c of await client.getGuildChannels(opts.guildId)) channels[c.id] = c.name;
    } catch {
      /* channel names are optional (used for #mentions) */
    }
  }
  const ctx = {
    guild,
    channel,
    roles,
    channels,
    range: {
      after: opts.afterMs ? new Date(opts.afterMs).toISOString() : null,
      before: opts.beforeMs ? new Date(opts.beforeMs).toISOString() : null,
    },
  };

  $("guild").textContent = guild ? guild.name : "Direct messages";
  $("channel").textContent = guild ? `#${channel.name}` : channel.name;
  if (channel.topic) {
    $("topic").textContent = channel.topic;
    $("topic").hidden = false;
  }
  setIcon($("icon"), (guild && guild.icon_url) || channel.icon_url, guild ? guild.name : channel.name);
  $("link").href = channelUrl(ctx);
  $("link").hidden = false;
  return ctx;
}

async function main() {
  bindControls();
  $("theme-label").textContent = currentTheme() === "light" ? "☀ Light" : "☾ Dark";
  try {
    const { uiTheme } = await chrome.storage.local.get("uiTheme");
    if (uiTheme === "light" || uiTheme === "dark") applyTheme(uiTheme);
  } catch {
    /* ignore */
  }
  setInterval(tick, 1000);
  for (const btn of document.querySelectorAll(".dl")) btn.classList.remove("selected");

  const opts = parseParams();
  state.opts = opts;
  for (const key of opts.formats) {
    const btn = document.querySelector(`.dl[data-format="${key}"]`);
    if (btn) btn.classList.add("selected");
  }
  $("range").textContent = describeRange(opts);
  $("bar").classList.add("indeterminate");

  const token = await getToken(opts.tabId);
  const client = new DiscordClient(token, { signal: controller.signal });
  client.onRateLimit = (ms) => setStatus(`Discord asked us to slow down - waiting ${(ms / 1000).toFixed(1)}s…`);

  state.ctx = await loadContext(client, opts);
  state.baseName = sanitizeFilename(
    `${state.ctx.guild ? state.ctx.guild.name + " - " : ""}${state.ctx.channel.name} - ${timestampForFilename()}`
  );
  state.startedAt = Date.now();
  setPhase("running");
  setStatus("Fetching messages…");

  try {
    for await (const batch of client.iterateMessages(opts.channelId, opts)) {
      ingest(batch);
      if (state.stopRequested) break;
      await waitWhilePaused();
      if (state.stopRequested) break;
    }
  } catch (err) {
    if (err && err.name === "AbortError" && state.stopRequested) {
      /* stopped by the user */
    } else if (state.normalized.length > 0) {
      state.partial = true;
      finish();
      setStatus(`Stopped early: ${err.message}. You can still download the ${state.normalized.length.toLocaleString()} messages fetched.`, "error");
      return;
    } else {
      throw err;
    }
  }
  if (state.stopRequested) state.partial = true;
  finish();
}

function finish() {
  setProgress(state.partial ? state.progress : 1);
  setPhase("done");
  updateStats();
  $("elapsed").textContent = formatDuration(activeMs());
  renderPreview();

  const count = state.normalized.length;
  if (!count) {
    setStatus("No messages found for this channel and time range.", "done");
    $("preview-empty").hidden = false;
    $("preview-empty").querySelector(".spinner").classList.add("still");
    $("preview-empty").querySelector("span").textContent = "Nothing to preview.";
    $("preview-count").textContent = "0 messages";
    return;
  }

  if (state.opts.auto) {
    for (const key of state.opts.formats) downloadFormat(key);
  }
  const what = `${count.toLocaleString()} messages${state.partial ? " (partial)" : ""}`;
  setStatus(state.opts.auto ? `Done - ${what} exported and downloaded.` : `Done - ${what} ready. Pick a format below to download.`, "done");
}

main().catch((err) => {
  setPhase("error");
  setProgress(0);
  setStatus(`Error: ${err && err.message ? err.message : err}`, "error");
  $("preview-empty").querySelector(".spinner").classList.add("still");
  $("preview-empty").querySelector("span").textContent = "Nothing to preview.";
});
