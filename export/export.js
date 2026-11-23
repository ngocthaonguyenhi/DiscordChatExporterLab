import { DiscordClient } from "../src/lib/api.js";
import { FORMATS, normalizeChannel, normalizeMessage } from "../src/lib/formatters.js";
import { formatDateTime, isSnowflake, sanitizeFilename, pad2 } from "../src/lib/util.js";

const $ = (id) => document.getElementById(id);
const controller = new AbortController();
let stoppedByUser = false;

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
}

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
  return { tabId, guildId, channelId, formats, afterMs: num("after"), beforeMs: num("before"), limit: num("limit") || 0 };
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

function download(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.textContent = `${filename} (${(blob.size / 1024).toFixed(1)} KB)`;
  const li = document.createElement("li");
  li.appendChild(a);
  $("files").appendChild(li);
  $("downloads").hidden = false;
  a.click();
  // Keep the object URL alive so the user can re-download from the list.
}

function timestampForFilename(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

async function main() {
  const opts = parseParams();
  $("cancel").addEventListener("click", () => {
    stoppedByUser = true;
    $("cancel").disabled = true;
    controller.abort();
  });

  const token = await getToken(opts.tabId);
  const client = new DiscordClient(token, { signal: controller.signal });
  client.onRateLimit = (ms) => setStatus(`Rate limited by Discord, waiting ${(ms / 1000).toFixed(1)}s…`);

  setStatus("Loading channel info…");
  const channel = normalizeChannel(await client.getChannel(opts.channelId));
  let guild = null;
  const roles = {};
  const channels = { [channel.id]: channel.name };
  if (opts.guildId !== "@me") {
    try {
      const g = await client.getGuild(opts.guildId);
      guild = { id: g.id, name: g.name };
      for (const r of g.roles || []) roles[r.id] = { name: r.name, color: r.color || 0 };
    } catch {
      guild = { id: opts.guildId, name: opts.guildId };
    }
    try {
      for (const c of await client.getGuildChannels(opts.guildId)) channels[c.id] = c.name;
    } catch {
      /* channel names are optional (used for #mentions) */
    }
  }
  const title = guild ? `${guild.name} / #${channel.name}` : channel.name;
  $("target").textContent = title;
  document.title = `Exporting ${title}`;

  if (opts.limit) {
    $("progress").max = opts.limit;
    $("progress").value = 0;
  }

  const raw = [];
  let partial = false;
  setStatus("Fetching messages…");
  try {
    for await (const batch of client.iterateMessages(opts.channelId, opts)) {
      raw.push(...batch);
      $("count").textContent = raw.length.toLocaleString();
      $("oldest").textContent = `Reached ${formatDateTime(batch[batch.length - 1].timestamp)}`;
      if (opts.limit) $("progress").value = raw.length;
      setStatus("Fetching messages…");
    }
  } catch (err) {
    if (err && err.name === "AbortError" && stoppedByUser) {
      partial = true;
    } else if (raw.length > 0) {
      partial = true;
      setStatus(`Stopped early: ${err.message}. Saving ${raw.length} messages.`, "error");
    } else {
      throw err;
    }
  }

  $("cancel").disabled = true;
  $("progress").max = 1;
  $("progress").value = 1;

  // API returns newest first; exports are chronological.
  const messages = raw.reverse().map(normalizeMessage);
  const ctx = {
    exportedAt: new Date().toISOString(),
    partial,
    guild,
    channel,
    roles,
    channels,
    range: {
      after: opts.afterMs ? new Date(opts.afterMs).toISOString() : null,
      before: opts.beforeMs ? new Date(opts.beforeMs).toISOString() : null,
    },
  };

  const base = sanitizeFilename(`${guild ? guild.name + " - " : ""}${channel.name} - ${timestampForFilename()}`);
  for (const key of opts.formats) {
    const fmt = FORMATS[key];
    download(fmt.render(messages, ctx), `${base}.${fmt.ext}`, fmt.mime);
  }

  document.title = `Done - ${title}`;
  if (!$("status").classList.contains("error")) {
    setStatus(`Done${partial ? " (partial)" : ""}: ${messages.length} messages exported.`, "done");
  }
}

main().catch((err) => {
  $("cancel").disabled = true;
  $("progress").max = 1;
  $("progress").value = 0;
  setStatus(`Error: ${err && err.message ? err.message : err}`, "error");
});
